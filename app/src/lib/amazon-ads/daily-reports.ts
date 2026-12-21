import "server-only";
import { addDays, lookbackRange, type AdProduct } from "@/lib/amazon-ads/calc";
import { AdsError, campaignReportStatus, downloadReport, requestReport, type Fetch } from "@/lib/amazon-ads/client";
import { DAILY_KINDS, KEEP_DAYS, dailyReportRequest, nextDailyRange, parseDailyReport, type DailyKind, type DailyParsed } from "@/lib/amazon-ads/daily-report-calc";
import { withActor, type Actor } from "@/lib/db";
import type { PoolClient } from "pg";

// 広告の実績を日ごとの行で残す（広告運用 追加設計書 10章・12章の1。仕様書 F14）。実績の読み込み（3時間おき）のついでに動く。
//   1. 頼んであるレポートができていれば取り、その期間の行を入れ替える（広告経由の売上はあとから増えるので、読み直した値で上書き）
//   2. 種類ごとに、きのうまでの14日をまだ頼んでいなければ頼む（1日1回）。頼んであれば、さかのぼれる分（60日）を31日ずつ取り直す
//   3. 400日より古い行を消す
// 頼めない種類は飛ばして記録する（つなぎ直しが要るときだけ投げる）。読むだけで、広告の設定は変えない。
// 変更案は、これまでどおり14日まとめの表（detail-reports.ts）を使う。

type Call = { accessToken: string; clientId: string; profileId: string };
const GIVE_UP_HOURS = 24;

export type DailySummary = {
  downloaded: number;
  rows: number;
  skipped: number;
  requested: number;
  pending: number;
  unavailable: { product: AdProduct; kind: DailyKind; error: string }[];
};

const TABLE: Record<DailyKind, string> = {
  targeting_daily: "core.ad_target_daily",
  search_terms_daily: "core.ad_search_term_daily",
  advertised_product: "core.ad_product_daily",
  purchased_product: "core.ad_purchased_daily",
};
const HAS_PRODUCT_COLUMN: Record<DailyKind, boolean> = {
  targeting_daily: true,
  search_terms_daily: true,
  advertised_product: false,
  purchased_product: false,
};

async function replaceRows(c: PoolClient, product: AdProduct, parsed: DailyParsed, start: string, end: string): Promise<void> {
  const table = TABLE[parsed.kind];
  if (HAS_PRODUCT_COLUMN[parsed.kind]) await c.query(`DELETE FROM ${table} WHERE ad_product = $1 AND metric_date BETWEEN $2 AND $3`, [product, start, end]);
  else await c.query(`DELETE FROM ${table} WHERE metric_date BETWEEN $1 AND $2`, [start, end]);
  if (parsed.kind === "advertised_product") {
    for (const r of parsed.rows)
      await c.query(
        `INSERT INTO core.ad_product_daily (metric_date, campaign_id, ad_group_id, ad_id, asin, seller_sku, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [r.date, r.campaignId, r.adGroupId, r.adId, r.asin, r.sellerSku, r.impressions, r.clicks, r.cost, r.sales, r.orders, r.units, r.sameSkuSales, r.sameSkuOrders],
      );
    return;
  }
  if (parsed.kind === "purchased_product") {
    for (const r of parsed.rows)
      await c.query(
        `INSERT INTO core.ad_purchased_daily (metric_date, campaign_id, ad_group_id, target_id, match_type, advertised_asin, advertised_sku, purchased_asin, orders, units, sales)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [r.date, r.campaignId, r.adGroupId, r.targetId, r.matchType, r.advertisedAsin, r.advertisedSku, r.purchasedAsin, r.orders, r.units, r.sales],
      );
    return;
  }
  for (const r of parsed.rows) {
    if (parsed.kind === "targeting_daily")
      await c.query(
        `INSERT INTO core.ad_target_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, match_type, impressions, clicks, cost, sales, orders, units)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [r.date, product, r.campaignId, r.adGroupId, r.targetId, r.targetText, r.matchType, r.impressions, r.clicks, r.cost, r.sales, r.orders, r.units],
      );
    else
      await c.query(
        `INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, match_type, search_term, impressions, clicks, cost, sales, orders, units)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
        [r.date, product, r.campaignId, r.adGroupId, r.targetId, r.targetText, r.matchType, r.searchTerm, r.impressions, r.clicks, r.cost, r.sales, r.orders, r.units],
      );
  }
}

export async function syncDailyReports(call: Call, actor: Actor, today: string, skipProducts: AdProduct[], f: Fetch = fetch): Promise<DailySummary> {
  const out: DailySummary = { downloaded: 0, rows: 0, skipped: 0, requested: 0, pending: 0, unavailable: [] };
  const kinds = Object.keys(TABLE);
  const pending = (
    await withActor(actor, (c) =>
      c.query<{ id: number; report_id: string; ad_product: AdProduct; report_kind: DailyKind; start_date: string; end_date: string; old: boolean }>(
        `SELECT id, report_id, ad_product, report_kind, start_date::text, end_date::text, requested_at < now() - make_interval(hours => $1) AS old
           FROM core.ad_report_requests WHERE status = 'pending' AND report_kind = ANY($2) ORDER BY id`,
        [GIVE_UP_HOURS, kinds],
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
    const parsed = parseDailyReport(await downloadReport(st.url, f), p.ad_product, p.report_kind, p.start_date, p.end_date);
    await withActor(actor, async (c) => {
      await replaceRows(c, p.ad_product, parsed, p.start_date, p.end_date);
      await c.query(`UPDATE core.ad_report_requests SET status = 'done', row_count = $2, finished_at = now() WHERE id = $1`, [p.id, parsed.rows.length]);
    });
    out.downloaded += 1;
    out.rows += parsed.rows.length;
    out.skipped += parsed.skipped;
  }

  const lookback = lookbackRange(today);
  // 種類ごとに、きのうまでの14日を頼んだか、いちばん古く頼んだ日はいつか（できた・待っているもの）
  const asked = (
    await withActor(actor, (c) =>
      c.query<{ k: string; latest: boolean; oldest: string }>(
        `SELECT ad_product || ':' || report_kind AS k, bool_or(end_date = $1::date) AS latest, min(start_date)::text AS oldest
           FROM core.ad_report_requests WHERE report_kind = ANY($2) AND status IN ('pending', 'done') GROUP BY 1`,
        [lookback.end, kinds],
      ),
    )
  ).rows;
  const byKey = new Map(asked.map((a) => [a.k, a]));
  for (const { product, kind } of DAILY_KINDS) {
    const key = `${product}:${kind}`;
    if (skipProducts.includes(product) || waiting.has(key)) continue;
    const a = byKey.get(key);
    const range = nextDailyRange(today, lookback, a?.latest ?? false, a?.oldest ?? null);
    if (!range) continue;
    let reportId: string;
    try {
      reportId = await requestReport(call, dailyReportRequest(product, kind, range.start, range.end), f);
    } catch (e) {
      if (!(e instanceof AdsError) || e.needsReauth) throw e;
      out.unavailable.push({ product, kind, error: e.message.slice(0, 200) });
      continue;
    }
    await withActor(actor, (c) =>
      c.query(`INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product, report_kind) VALUES ($1, $2, $3, $4, $5)`, [
        reportId, range.start, range.end, product, kind,
      ]),
    );
    out.requested += 1;
    out.pending += 1;
  }

  // 古い行を消す（1日1回で足りるが、軽いので毎回）
  const cutoff = addDays(today, -KEEP_DAYS);
  await withActor(actor, async (c) => {
    for (const table of Object.values(TABLE)) await c.query(`DELETE FROM ${table} WHERE metric_date < $1`, [cutoff]);
  });
  return out;
}
