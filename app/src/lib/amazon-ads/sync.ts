import "server-only";
import { AD_PRODUCTS, lookbackRange, parseCampaignReport, type AdProduct, type AdsConfig } from "@/lib/amazon-ads/calc";
import { AdsError, campaignReportStatus, downloadReport, requestCampaignReport, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess, reportAdsHealth } from "@/lib/amazon-ads/connection";
import { structureDue } from "@/lib/amazon-ads/structure-calc";
import { syncAdStructure, type StructureSummary } from "@/lib/amazon-ads/structure";
import { generateProposalsIfDue, type GenerateSummary } from "@/lib/amazon-ads/proposals";
import { syncDailyReports, type DailySummary } from "@/lib/amazon-ads/daily-reports";
import { runDiagnosisIfDue, type DiagnosisResult } from "@/lib/amazon-ads/diagnosis";
import { classifyTermsIfDue, type RelevanceResult } from "@/lib/amazon-ads/relevance";
import { syncDetailReports, type DetailSummary } from "@/lib/amazon-ads/detail-reports";
import { addAiNotes, type AiNotesResult } from "@/lib/amazon-ads/ai-notes";
import { withActor, type Actor } from "@/lib/db";

// 広告の実績を読み込む（仕様書 F14）。レポートは非同期なので、1回の読み込みで次の2つをする。
//   1. 前に頼んだレポートができていれば取り、キャンペーンと日ごとの数字を入れる（同じ日は上書き）
//   2. 待っているレポートがなければ、きのうまでの14日ぶんを新しく頼む（広告経由の売上はあとから増えるため）
// SP・SB・SD は別々のレポート。SB・SD を頼めない（使っていない・権限がない）ときは飛ばして、SP だけでも続ける。
// 数時間おきに呼べば、頼んだ次の回で取り込める。読むだけで、広告の設定は変えない。

const KIND = "amazon_ads";
/** これより長く待っても できないレポートは、あきらめて頼み直す */
const REPORT_GIVE_UP_HOURS = 24;

export type AdsSyncSummary = {
  downloaded: number;
  rows: number;
  skipped: number;
  requested: boolean;
  pending: number;
  /** 頼めなかった種類（SB・SD）と理由 */
  unavailable: { product: AdProduct; error: string }[];
  /** 広告の中身を読み直したとき（6時間おき）の件数。読めなかったら error */
  structure?: StructureSummary | { error: string };
  /** キーワード・ターゲットごと、検索語句ごとの実績（1日1回頼む） */
  details?: DetailSummary;
  daily?: DailySummary;
  diagnosis?: DiagnosisResult | { error: string };
  relevance?: RelevanceResult | { error: string };
  /** 広告の変更案を作ったとき（1日1回）の件数。作れなかったら error */
  proposals?: GenerateSummary | { error: string };
  /** 案に Claude の補足を付けたとき */
  aiNotes?: AiNotesResult | { error: string };
};
export type AdsSyncResult = { ok: true; summary: AdsSyncSummary } | { ok: false; error: string; needsReauth?: boolean };

export async function syncAds(config: AdsConfig, actor: Actor, mode: "manual" | "scheduled", today: string, f: Fetch = fetch): Promise<AdsSyncResult> {
  const run = await withActor(actor, (c) =>
    c.query<{ id: number }>(`INSERT INTO core.integration_runs (kind, mode) VALUES ($1, $2) RETURNING id`, [KIND, mode]),
  );
  const runId = run.rows[0].id;
  const summary: AdsSyncSummary = { downloaded: 0, rows: 0, skipped: 0, requested: false, pending: 0, unavailable: [] };
  const finish = async (ok: boolean, error: string | null): Promise<void> => {
    await withActor(actor, (c) =>
      c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = $2, error = $3, summary = $4 WHERE id = $1`, [
        runId,
        ok,
        error?.slice(0, 300) ?? null,
        JSON.stringify(summary),
      ]),
    );
    if (mode === "scheduled") await reportAdsHealth(ok, error);
  };

  const access = await getAdsAccess(config, actor, f);
  if (!access.ok) {
    await finish(false, access.error);
    return { ok: false, error: access.error, needsReauth: access.needsReauth };
  }
  if (!access.profileId) {
    const error = "広告のプロファイル（日本の出品者）を選んでください。";
    await finish(false, error);
    return { ok: false, error };
  }
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };

  try {
    // 1. 頼んであるレポート
    const pending = await withActor(actor, (c) =>
      c.query<{ id: number; report_id: string; ad_product: AdProduct; old: boolean }>(
        `SELECT id, report_id, ad_product, requested_at < now() - make_interval(hours => $1) AS old
           FROM core.ad_report_requests WHERE status = 'pending' AND report_kind = 'campaigns' ORDER BY id`,
        [REPORT_GIVE_UP_HOURS],
      ),
    );
    const waiting = new Set<AdProduct>();
    for (const p of pending.rows) {
      const st = await campaignReportStatus(call, p.report_id, f);
      if (st.status === "pending") {
        if (p.old) {
          await withActor(actor, (c) =>
            c.query(`UPDATE core.ad_report_requests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [p.id, `${REPORT_GIVE_UP_HOURS}時間たってもできなかった`]),
          );
        } else {
          summary.pending += 1;
          waiting.add(p.ad_product);
        }
        continue;
      }
      if (st.status === "failed") {
        await withActor(actor, (c) =>
          c.query(`UPDATE core.ad_report_requests SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [p.id, st.reason]),
        );
        continue;
      }
      const { rows, skipped } = parseCampaignReport(await downloadReport(st.url, f), p.ad_product);
      await withActor(actor, async (c) => {
        for (const r of rows) {
          // レポートの名前・状態・予算は、レポートを頼んだときのもの。あとで止めた・予算を変えた分を古い値に戻さないよう、
          // 広告の中身を読めている（synced_at がある）か、この画面で作ったキャンペーンには上書きしない
          await c.query(
            `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget) VALUES ($1, $5, $2, $3, $4)
             ON CONFLICT (campaign_id) DO UPDATE SET name = $2, state = coalesce($3, core.ad_campaigns.state),
                    daily_budget = coalesce($4, core.ad_campaigns.daily_budget), ad_product = $5, updated_at = now()
              WHERE core.ad_campaigns.synced_at IS NULL AND NOT EXISTS (SELECT 1 FROM core.ad_campaign_drafts d WHERE d.campaign_id = core.ad_campaigns.campaign_id)`,
            [r.campaignId, r.name, r.state, r.dailyBudget, p.ad_product],
          );
          await c.query(
            `INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (metric_date, campaign_id) DO UPDATE SET impressions = $3, clicks = $4, cost = $5, sales = $6, orders = $7, units = $8, updated_at = now()`,
            [r.date, r.campaignId, r.impressions, r.clicks, r.cost, r.sales, r.orders, r.units],
          );
        }
        await c.query(`UPDATE core.ad_report_requests SET status = 'done', row_count = $2, finished_at = now() WHERE id = $1`, [p.id, rows.length]);
      });
      summary.downloaded += 1;
      summary.rows += rows.length;
      summary.skipped += skipped;
    }

    // 2. 種類ごとに、待っているレポートがなければ新しく頼む。SP が頼めなければ失敗、SB・SD は飛ばして記録だけ
    const { start, end } = lookbackRange(today);
    for (const product of AD_PRODUCTS) {
      if (waiting.has(product)) continue;
      let reportId: string;
      try {
        reportId = await requestCampaignReport(call, start, end, f, product);
      } catch (e) {
        if (product === "sp" || !(e instanceof AdsError) || e.needsReauth) throw e;
        summary.unavailable.push({ product, error: e.message.slice(0, 200) });
        continue;
      }
      await withActor(actor, (c) =>
        c.query(`INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product) VALUES ($1, $2, $3, $4)`, [reportId, start, end, product]),
      );
      summary.requested = true;
      summary.pending += 1;
    }
    // 2b. キーワード・ターゲットごと、検索語句ごとの実績（1日1回）。キャンペーンのレポートを頼めない種類は飛ばす
    summary.details = await syncDetailReports(call, actor, today, summary.unavailable.map((u) => u.product), f);
    // 2c. 実績を日ごとの行で残す（検索語句・ターゲット・広告した商品・購入商品。広告運用 追加設計書 10章）
    summary.daily = await syncDailyReports(call, actor, today, summary.unavailable.map((u) => u.product), f);

    // 3. 広告の中身（キャンペーン・広告グループ・広告・ターゲット）を、前に読んでから6時間たっていれば読み直す。
    //    読めなくても実績の取り込みは成功のまま（つなぎ直しが要るときだけ失敗）
    const [st] = (
      await withActor(actor, (c) => c.query<{ t: Date | null }>(`SELECT structure_synced_at AS t FROM core.ads_connections WHERE id = $1`, [access.connectionId]))
    ).rows;
    if (structureDue(st?.t ?? null, new Date())) {
      try {
        summary.structure = await syncAdStructure(call, actor, f);
        await withActor(actor, (c) => c.query(`UPDATE core.ads_connections SET structure_synced_at = now() WHERE id = $1`, [access.connectionId]));
      } catch (e) {
        if (e instanceof AdsError && e.needsReauth) throw e;
        summary.structure = { error: (e instanceof Error ? e.message : "不明なエラー").slice(0, 200) };
      }
    }
    // 4. 中身を読めていれば、1日1回、広告の変更案を作る（反映はしない。代表が承認してから）
    if (!(summary.structure && "error" in summary.structure)) {
      // 案を作る前に、検索語句の関連性を Claude で仕分ける（1日1回。鍵がない環境では何もしない。失敗しても案は作る）
      try {
        summary.relevance = await classifyTermsIfDue();
      } catch (e) {
        summary.relevance = { error: (e instanceof Error ? e.message : "不明なエラー").slice(0, 200) };
      }
      try {
        const g = await generateProposalsIfDue();
        if (g) {
          summary.proposals = g;
          // 案を作ったら Claude の補足を付ける（鍵がない環境では何もしない。失敗しても案はそのまま）
          try {
            summary.aiNotes = await addAiNotes();
          } catch (e) {
            summary.aiNotes = { error: (e instanceof Error ? e.message : "不明なエラー").slice(0, 200) };
          }
        }
      } catch (e) {
        summary.proposals = { error: (e instanceof Error ? e.message : "不明なエラー").slice(0, 200) };
      }
    }
    // 5. 月曜は、週1回の診断（広告かページか）を作る（追加設計書 9章。読むだけ。失敗しても取り込みは成功のまま）
    try {
      summary.diagnosis = await runDiagnosisIfDue();
    } catch (e) {
      summary.diagnosis = { error: (e instanceof Error ? e.message : "不明なエラー").slice(0, 200) };
    }
    await withActor(actor, (c) => c.query(`UPDATE core.ads_connections SET last_synced_at = now(), last_error = NULL WHERE id = $1`, [access.connectionId]));
  } catch (e) {
    const message = e instanceof Error ? e.message : "不明なエラー";
    await withActor(actor, (c) => c.query(`UPDATE core.ads_connections SET last_error = $2 WHERE id = $1`, [access.connectionId, message.slice(0, 300)]));
    await finish(false, message);
    return { ok: false, error: message };
  }
  await finish(true, null);
  return { ok: true, summary };
}
