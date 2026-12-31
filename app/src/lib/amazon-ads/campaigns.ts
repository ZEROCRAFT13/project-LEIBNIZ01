import "server-only";
import { adsConfigFromEnv, type AdProduct, type AdsConfig } from "@/lib/amazon-ads/calc";
import { budgetCapStatus, capCheck } from "@/lib/amazon-ads/cap";
import { AdsError, archiveCampaign, updateCampaign, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess } from "@/lib/amazon-ads/connection";
import { campaignArchiveBody, campaignName, campaignUpdateBody, updateResult } from "@/lib/amazon-ads/proposal-calc";
import { activeRule } from "@/lib/amazon-ads/pacing";
import { spendFromUsage } from "@/lib/amazon-ads/pacing-calc";
import { query, withActor, type Actor } from "@/lib/db";
import { addDays } from "@/lib/fba-restock-calc";
import { todayJst } from "@/lib/format";

// 広告の運用：キャンペーンの一覧と、代表が画面から直す操作（名前・1日の予算・停止・再開・削除）。
//   ・代表が押したときだけ広告 API で変える（ルール4：人の操作）。予算の引き上げ・再開は広告の1日の上限を超えない
//   ・変えた結果（反映した・失敗した）は変更案の表に origin = 'manual' で残す（「最近決まった案」に出る）
//   ・削除は Amazon ではアーカイブ（元に戻せない）。アーカイブしたキャンペーンは一覧に出さない

export type CampaignRow = {
  campaignId: string;
  adProduct: AdProduct;
  name: string;
  /** ENABLED（配信中）・PAUSED（一時停止）など。大文字にそろえる */
  state: string;
  dailyBudget: number | null;
  /** SP のオート・マニュアル（わかるときだけ） */
  targeting: string | null;
  cost7: number;
  clicks7: number;
  sales7: number;
  /** 時間帯の自動運用の対象か */
  paced: boolean;
  /** 今日（日本時間）の予算の使い具合（%）と使った額の目安（円）。今日まだ読んでいなければ null */
  todayUsagePct: number | null;
  todaySpend: number | null;
  usageAt: Date | null;
};

export async function listCampaigns(now: Date = new Date()): Promise<CampaignRow[]> {
  const since = addDays(todayJst(now), -7);
  const [rows, rule] = await Promise.all([
    query<{
      campaignId: string;
      adProduct: AdProduct;
      name: string;
      state: string | null;
      dailyBudget: number | null;
      targeting: string | null;
      cost7: number;
      clicks7: number;
      sales7: number;
      usagePct: number | null;
      usageBudget: number | null;
      usageAt: Date | null;
    }>(
      `SELECT c.campaign_id AS "campaignId", c.ad_product AS "adProduct", c.name, upper(coalesce(c.state, '')) AS state, c.daily_budget::int AS "dailyBudget", c.targeting,
              (SELECT coalesce(sum(d.cost), 0)::int FROM core.ad_campaign_daily d WHERE d.campaign_id = c.campaign_id AND d.metric_date >= $1::date) AS cost7,
              (SELECT coalesce(sum(d.clicks), 0)::int FROM core.ad_campaign_daily d WHERE d.campaign_id = c.campaign_id AND d.metric_date >= $1::date) AS clicks7,
              (SELECT coalesce(sum(d.sales), 0)::int FROM core.ad_campaign_daily d WHERE d.campaign_id = c.campaign_id AND d.metric_date >= $1::date) AS sales7,
              u.usage_pct::float AS "usagePct", u.budget AS "usageBudget", u.captured_at AS "usageAt"
         FROM core.ad_campaigns c
         LEFT JOIN LATERAL (SELECT usage_pct, budget, captured_at FROM core.ad_budget_usage b
                             WHERE b.campaign_id = c.campaign_id AND b.captured_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Tokyo')
                             ORDER BY captured_at DESC LIMIT 1) u ON true
        WHERE upper(coalesce(c.state, '')) <> 'ARCHIVED'
        ORDER BY upper(coalesce(c.state, '')) = 'ENABLED' DESC, c.ad_product, c.name`,
      [since, todayJst(now)],
    ),
    activeRule(),
  ]);
  const paced = new Set(rule?.campaignIds ?? []);
  return rows.map(({ usagePct, usageBudget, usageAt, ...r }) => ({
    ...r,
    state: r.state ?? "",
    paced: paced.has(r.campaignId),
    todayUsagePct: usagePct,
    todaySpend: spendFromUsage(usagePct, usageBudget ?? r.dailyBudget),
    usageAt,
  }));
}

export type CampaignChange = { kind: "rename"; name: unknown } | { kind: "budget"; value: unknown } | { kind: "pause" } | { kind: "resume" } | { kind: "archive" };

const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;

/** 代表が画面でキャンペーンを直す。押したときだけ呼ぶ（ルール4） */
export async function changeCampaign(
  userId: number,
  campaignId: string,
  change: CampaignChange,
  config: AdsConfig | null = adsConfigFromEnv(),
  f: Fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const actor: Actor = { kind: "user", userId };
  const [c] = await query<{ ad_product: AdProduct; name: string; state: string; daily_budget: number | null }>(
    `SELECT ad_product, name, upper(coalesce(state, '')) AS state, daily_budget::int AS daily_budget FROM core.ad_campaigns WHERE campaign_id = $1`,
    [campaignId],
  );
  if (!c) return { ok: false, message: "そのキャンペーンはありません。" };
  if (c.state === "ARCHIVED") return { ok: false, message: "削除したキャンペーンは変えられません。" };

  // 中身を確かめる（数字はプログラムで）
  let newName: string | null = null;
  let budget: number | null = null;
  if (change.kind === "rename") {
    const n = campaignName(change.name);
    if (!n.ok) return n;
    if (n.name === c.name) return { ok: false, message: "名前が今と同じです。" };
    newName = n.name;
  } else if (change.kind === "budget") {
    const t = String(change.value ?? "").normalize("NFKC").replace(/[,円\s]/g, "");
    budget = /^\d{1,7}$/.test(t) ? Number(t) : NaN;
    if (!Number.isInteger(budget) || budget < 100 || budget > 1_000_000) return { ok: false, message: "1日の予算は 100〜1,000,000円の整数にしてください。" };
    if (budget === c.daily_budget) return { ok: false, message: "1日の予算が今と同じです。" };
  } else if (change.kind === "pause" && c.state !== "ENABLED") return { ok: false, message: "配信中のキャンペーンだけ止められます。" };
  else if (change.kind === "resume" && c.state !== "PAUSED") return { ok: false, message: "一時停止中のキャンペーンだけ再開できます。" };

  // 広告の1日の上限（ルール4）：配信中の予算を上げる・再開するときは超えない
  const delta =
    change.kind === "budget" && c.state === "ENABLED" ? budget! - (c.daily_budget ?? 0) : change.kind === "resume" ? (c.daily_budget ?? 0) : 0;
  if (delta > 0) {
    const cs = await budgetCapStatus();
    const ok = capCheck(cs.cap, cs.used, delta);
    if (!ok.ok) return ok;
  }

  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };
  const access = await getAdsAccess(config, actor, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。設定 → Amazon 広告で選んでください。" };
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };

  let result: { ok: true } | { ok: false; error: string };
  try {
    const body =
      change.kind === "archive"
        ? await archiveCampaign(call, c.ad_product, campaignArchiveBody(c.ad_product, campaignId), f)
        : await updateCampaign(
            call,
            c.ad_product,
            campaignUpdateBody(
              c.ad_product,
              campaignId,
              change.kind === "rename" ? { name: newName! } : change.kind === "budget" ? { dailyBudget: budget! } : { state: change.kind === "pause" ? "PAUSED" : "ENABLED" },
            ),
            f,
          );
    result = updateResult(c.ad_product, body);
  } catch (e) {
    result = { ok: false, error: e instanceof AdsError ? e.message : "広告 API につながりませんでした。" };
  }

  const reason =
    change.kind === "rename"
      ? `代表が画面で名前を変えた（「${c.name}」→「${newName}」）`
      : change.kind === "budget"
        ? `代表が画面で1日の予算を変えた（${c.daily_budget === null ? "—" : yen(c.daily_budget)} → ${yen(budget!)}）`
        : change.kind === "pause"
          ? "代表が画面で止めた"
          : change.kind === "resume"
            ? "代表が画面で再開した"
            : "代表が画面で削除した（アーカイブ）";
  return withActor(actor, async (db) => {
    await db.query(
      `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, new_name, reason, origin, status, decided_by, decided_at, applied_at, error)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'manual', $8, $9, now(), $10, $11)`,
      [
        change.kind,
        c.ad_product,
        campaignId,
        change.kind === "budget" ? c.daily_budget : null,
        change.kind === "budget" ? budget : null,
        newName,
        reason.slice(0, 500),
        result.ok ? "applied" : "failed",
        userId,
        result.ok ? new Date() : null,
        result.ok ? null : result.error.slice(0, 300),
      ],
    );
    if (!result.ok) return { ok: false, message: `変えられませんでした：${result.error}` };
    // 写しも合わせる（次に広告の中身を読むときにも Amazon から読み直す）
    if (change.kind === "rename") await db.query(`UPDATE core.ad_campaigns SET name = $2, updated_at = now() WHERE campaign_id = $1`, [campaignId, newName]);
    else if (change.kind === "budget") await db.query(`UPDATE core.ad_campaigns SET daily_budget = $2, updated_at = now() WHERE campaign_id = $1`, [campaignId, budget]);
    else
      await db.query(`UPDATE core.ad_campaigns SET state = $2, updated_at = now() WHERE campaign_id = $1`, [
        campaignId,
        change.kind === "pause" ? "PAUSED" : change.kind === "resume" ? "ENABLED" : "ARCHIVED",
      ]);
    const done = { rename: "名前を変えました。", budget: "1日の予算を変えました。", pause: "止めました。", resume: "再開しました。", archive: "削除しました（Amazon ではアーカイブ）。" }[change.kind];
    return { ok: true, message: done };
  });
}

/** キャンペーンで広告している出品。listingId・機種は、機種にひもづいていなければ null */
export type CampaignListing = { listingId: number | null; asin: string; skuCode: string | null; skuName: string | null };

/** キャンペーンごとの、広告している出品（止めた広告も含む。アーカイブは除く）。広告の写しがまだないものは、作ったときの下書きから */
export async function listCampaignListings(): Promise<Map<string, CampaignListing[]>> {
  const rows = await query<CampaignListing & { campaignId: string }>(
    `SELECT DISTINCT x.campaign_id AS "campaignId", x.listing_id::int AS "listingId", x.asin, k.code AS "skuCode", k.name AS "skuName"
       FROM (SELECT a.campaign_id, u.asin, l.id AS listing_id, l.sku_id
               FROM core.ad_ads a CROSS JOIN LATERAL unnest(a.asins) AS u(asin)
               LEFT JOIN core.amazon_listings l ON l.asin = u.asin AND l.active AND (cardinality(a.seller_skus) = 0 OR l.seller_sku = ANY(a.seller_skus))
              WHERE a.state <> 'ARCHIVED'
             UNION
             SELECT d.campaign_id, l.asin, l.id, l.sku_id FROM core.ad_campaign_drafts d
               JOIN core.ad_draft_listings dl ON dl.draft_id = d.id JOIN core.amazon_listings l ON l.id = dl.listing_id
              WHERE d.campaign_id IS NOT NULL AND l.active AND NOT EXISTS (SELECT 1 FROM core.ad_ads a WHERE a.campaign_id = d.campaign_id)) x
       LEFT JOIN core.skus k ON k.id = x.sku_id
      ORDER BY 1, 4 NULLS LAST, 3, 2`,
  );
  const out = new Map<string, CampaignListing[]>();
  for (const { campaignId, ...l } of rows) out.set(campaignId, [...(out.get(campaignId) ?? []), l]);
  return out;
}
