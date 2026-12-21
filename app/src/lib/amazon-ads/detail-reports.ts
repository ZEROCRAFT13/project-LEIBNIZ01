import "server-only";
import { lookbackRange, type AdProduct } from "@/lib/amazon-ads/calc";
import { AdsError, campaignReportStatus, downloadReport, requestReport, type Fetch } from "@/lib/amazon-ads/client";
import { DETAIL_KINDS, detailReportRequest, parseDetailReport, type DetailKind } from "@/lib/amazon-ads/detail-report-calc";
import { withActor, type Actor } from "@/lib/db";

// キーワード・ターゲットごと、検索語句ごとの実績を読む（仕様書 F14）。実績の読み込み（3時間おき）のついでに動く。
//   1. 頼んであるレポートができていれば取り、その種類（SP・SB・SD × ターゲット・検索語句）の表を丸ごと入れ替える
//   2. 種類ごとに、きのうまでの14日ぶんをまだ頼んでいなければ頼む（1日1回）
// 頼めない種類は飛ばして記録する（つなぎ直しが要るときだけ投げる）。読むだけで、広告の設定は変えない。

type Call = { accessToken: string; clientId: string; profileId: string };
const GIVE_UP_HOURS = 24;

export type DetailSummary = {
  downloaded: number;
  rows: number;
  skipped: number;
  requested: number;
  pending: number;
  unavailable: { product: AdProduct; kind: DetailKind; error: string }[];
};

export async function syncDetailReports(call: Call, actor: Actor, today: string, skipProducts: AdProduct[], f: Fetch = fetch): Promise<DetailSummary> {
  const out: DetailSummary = { downloaded: 0, rows: 0, skipped: 0, requested: 0, pending: 0, unavailable: [] };
  const pending = (
    await withActor(actor, (c) =>
      c.query<{ id: number; report_id: string; ad_product: AdProduct; report_kind: DetailKind; start_date: string; end_date: string; old: boolean }>(
        `SELECT id, report_id, ad_product, report_kind, start_date::text, end_date::text, requested_at < now() - make_interval(hours => $1) AS old
           FROM core.ad_report_requests WHERE status = 'pending' AND report_kind IN ('targeting', 'search_terms') ORDER BY id`,
        [GIVE_UP_HOURS],
      ),
    )
  ).rows;
  const waiting = new Set<string>();
  for (const p of pending) {
    const st = await campaignReportStatus(call, p.report_id, f);
    if (st.status === "pending") {
      if (p.old)
        await withActor(actor, (c) =>
          c.query(`UPDATE core.ad_report_requests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [p.id, `${GIVE_UP_HOURS}時間たってもできなかった`]),
        );
      else {
        out.pending += 1;
        waiting.add(`${p.ad_product}:${p.report_kind}`);
      }
      continue;
    }
    if (st.status === "failed") {
      await withActor(actor, (c) => c.query(`UPDATE core.ad_report_requests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [p.id, st.reason]));
      continue;
    }
    const { rows, skipped } = parseDetailReport(await downloadReport(st.url, f), p.ad_product, p.report_kind);
    const table = p.report_kind === "targeting" ? "core.ad_target_stats" : "core.ad_search_term_stats";
    await withActor(actor, async (c) => {
      await c.query(`DELETE FROM ${table} WHERE ad_product = $1`, [p.ad_product]);
      for (const r of rows) {
        if (p.report_kind === "targeting")
          await c.query(
            `INSERT INTO core.ad_target_stats (ad_product, period_start, period_end, campaign_id, ad_group_id, target_id, target_text, match_type,
                                               impressions, clicks, cost, sales, orders, units)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
            [p.ad_product, p.start_date, p.end_date, r.campaignId, r.adGroupId, r.targetId, r.targetText, r.matchType, r.impressions, r.clicks, r.cost, r.sales, r.orders, r.units],
          );
        else
          await c.query(
            `INSERT INTO core.ad_search_term_stats (ad_product, period_start, period_end, campaign_id, ad_group_id, target_id, target_text, match_type, search_term,
                                                    impressions, clicks, cost, sales, orders, units)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
            [p.ad_product, p.start_date, p.end_date, r.campaignId, r.adGroupId, r.targetId, r.targetText, r.matchType, r.searchTerm, r.impressions, r.clicks, r.cost, r.sales, r.orders, r.units],
          );
      }
      await c.query(`UPDATE core.ad_report_requests SET status = 'done', row_count = $2, finished_at = now() WHERE id = $1`, [p.id, rows.length]);
    });
    out.downloaded += 1;
    out.rows += rows.length;
    out.skipped += skipped;
  }

  const { start, end } = lookbackRange(today);
  // 同じ14日（きのうまで）のレポートを、もう頼んだ・取り込んだ種類は頼まない（＝1日1回）
  const requestedToday = new Set(
    (
      await withActor(actor, (c) =>
        c.query<{ k: string }>(
          `SELECT DISTINCT ad_product || ':' || report_kind AS k FROM core.ad_report_requests
            WHERE report_kind IN ('targeting', 'search_terms') AND end_date = $1 AND status IN ('pending', 'done')`,
          [end],
        ),
      )
    ).rows.map((r) => r.k),
  );
  for (const { product, kind } of DETAIL_KINDS) {
    const key = `${product}:${kind}`;
    if (skipProducts.includes(product) || waiting.has(key) || requestedToday.has(key)) continue;
    let reportId: string;
    try {
      reportId = await requestReport(call, detailReportRequest(product, kind, start, end), f);
    } catch (e) {
      if (!(e instanceof AdsError) || e.needsReauth) throw e;
      out.unavailable.push({ product, kind, error: e.message.slice(0, 200) });
      continue;
    }
    await withActor(actor, (c) =>
      c.query(`INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product, report_kind) VALUES ($1, $2, $3, $4, $5)`, [reportId, start, end, product, kind]),
    );
    out.requested += 1;
    out.pending += 1;
  }
  return out;
}
