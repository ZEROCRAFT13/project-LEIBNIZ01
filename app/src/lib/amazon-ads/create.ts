import "server-only";
import { adsConfigFromEnv, type AdsConfig } from "@/lib/amazon-ads/calc";
import { AdsError, createSd, createTargets, createV1, keywordRecommendations, listBrands, searchAssets, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess } from "@/lib/amazon-ads/connection";
import {
  createAdBody,
  createAdGroupBody,
  createCampaignBody,
  createdId,
  createdTargets,
  createKeywordsBody,
  assetSearchBody,
  keywordRecRequest,
  parseAssets,
  parseBrands,
  sbAdGroupBody,
  sbCampaignBody,
  sbKeywordsBody,
  sbAdBody,
  type SbCard,
  type SbLandingType,
  type AssetOption,
  type BrandOption,
  type SbDraftInput,
  type SbFormat,
  parseKeywordRecs,
  sdAdGroupBody,
  sdCampaignBody,
  sdCreatedIds,
  sdProductAdBody,
  sdTargetKey,
  sdTargetsBody,
  type SdDraftInput,
  type SdTactic,
  type SdTarget,
  type DraftInput,
  type DraftKeyword,
  type KeywordRec,
} from "@/lib/amazon-ads/create-calc";
import { query, withActor, type Actor } from "@/lib/db";
import { todayJst } from "@/lib/format";

// 新しい広告キャンペーンの作成（仕様書 F14）。下書きを作り、代表が「承認して作成」を押したときだけ広告 API で作る（ルール4）。
//   ・キャンペーン → 広告グループ → 広告 → キーワード の順。作れた ID をそのつど残し、失敗したら続きからやり直せる
//   ・作れたキャンペーンは写し（ad_campaigns）にも入れる。中身の細かいところは次の読み込みで Amazon から読み直す

export type ListingOption = { id: number; skuCode: string; skuName: string; sellerSku: string; asin: string; fulfillment: string };

/** 広告できる出品（登録してある・有効なもの） */
export async function listAdListings(): Promise<ListingOption[]> {
  return query<ListingOption>(
    `SELECT l.id::int AS id, s.code AS "skuCode", s.name AS "skuName", l.seller_sku AS "sellerSku", l.asin, l.fulfillment
       FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id
      WHERE l.active ORDER BY s.code, l.fulfillment`,
  );
}

export async function saveDraft(userId: number, d: DraftInput): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    const l = await c.query(`SELECT 1 FROM core.amazon_listings WHERE id = $1 AND active`, [d.listingId]);
    if (l.rowCount === 0) return { ok: false as const, message: "その出品は見つからないか、使っていません。" };
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, created_by)
       VALUES ('sp', $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [d.targeting, d.name, d.listingId, d.dailyBudget, d.defaultBid, JSON.stringify(d.keywords), userId],
    );
    return { ok: true as const, id: Number(r.rows[0].id) };
  });
}

/** SD の下書きを保存する（まだ何も作らない） */
export async function saveSdDraft(userId: number, d: SdDraftInput): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    const l = await c.query(`SELECT 1 FROM core.amazon_listings WHERE id = $1 AND active`, [d.listingId]);
    if (l.rowCount === 0) return { ok: false as const, message: "その出品は見つからないか、使っていません。" };
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, sd_targets, created_by)
       VALUES ('sd', 'manual', $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [d.name, d.listingId, d.dailyBudget, d.defaultBid, d.tactic, JSON.stringify(d.targets), userId],
    );
    return { ok: true as const, id: Number(r.rows[0].id) };
  });
}

/** SB の下書きを保存する（まだ何も作らない） */
export async function saveSbDraft(userId: number, d: SbDraftInput): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    const l = await c.query(`SELECT 1 FROM core.amazon_listings WHERE id = $1 AND active`, [d.listingId]);
    if (l.rowCount === 0) return { ok: false as const, message: "その出品は見つからないか、使っていません。" };
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name,
                                            headline, landing_url, video_asset_id, video_asset_version, logo_asset_id, logo_asset_version,
                                            landing_type, sb_asins, sb_cards, created_by)
       VALUES ('sb', 'manual', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING id`,
      [
        d.name, d.listingId, d.dailyBudget, d.defaultBid, JSON.stringify(d.keywords), d.format, d.brandEntityId, d.brandName,
        d.headline, d.landingUrl, d.video?.assetId ?? null, d.video?.version ?? null, d.logo?.assetId ?? null, d.logo?.version ?? null,
        d.landingType, JSON.stringify(d.asins), JSON.stringify(d.cards), userId,
      ],
    );
    return { ok: true as const, id: Number(r.rows[0].id) };
  });
}

export type DraftRow = {
  id: number;
  adProduct: "sp" | "sb" | "sd";
  targeting: "auto" | "manual";
  name: string;
  skuCode: string;
  sellerSku: string;
  asin: string;
  dailyBudget: number;
  defaultBid: number;
  keywords: DraftKeyword[];
  keywordsDone: string[];
  tactic: SdTactic | null;
  sdTargets: SdTarget[];
  targetsDone: string[];
  sbFormat: SbFormat | null;
  brandName: string | null;
  headline: string | null;
  videoAssetId: string | null;
  sbAsins: string[];
  sbCards: SbCard[];
  landingType: SbLandingType | null;
  status: "draft" | "created" | "failed" | "discarded";
  campaignId: string | null;
  error: string | null;
  createdAt: Date;
  decidedAt: Date | null;
};

const DRAFT_SELECT = `SELECT d.id::int AS id, d.ad_product AS "adProduct", d.targeting, d.name, s.code AS "skuCode", l.seller_sku AS "sellerSku", l.asin,
        d.daily_budget AS "dailyBudget", d.default_bid AS "defaultBid", d.keywords, d.keywords_done AS "keywordsDone",
        d.tactic, d.sd_targets AS "sdTargets", d.targets_done AS "targetsDone", d.status,
        d.sb_format AS "sbFormat", d.brand_name AS "brandName", d.headline, d.video_asset_id AS "videoAssetId",
        d.sb_asins AS "sbAsins", d.sb_cards AS "sbCards", d.landing_type AS "landingType",
        d.campaign_id AS "campaignId", d.error, d.created_at AS "createdAt", d.decided_at AS "decidedAt"
   FROM core.ad_campaign_drafts d JOIN core.amazon_listings l ON l.id = d.listing_id JOIN core.skus s ON s.id = l.sku_id`;

export async function listDrafts(): Promise<{ open: DraftRow[]; recent: DraftRow[] }> {
  const [open, recent] = await Promise.all([
    query<DraftRow>(`${DRAFT_SELECT} WHERE d.status IN ('draft', 'failed') ORDER BY d.id`),
    query<DraftRow>(`${DRAFT_SELECT} WHERE d.status IN ('created', 'discarded') ORDER BY d.decided_at DESC LIMIT 20`),
  ]);
  return { open, recent };
}

export async function discardDraft(userId: number, id: number): Promise<{ ok: boolean; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    const r = await c.query(
      `UPDATE core.ad_campaign_drafts SET status = 'discarded', decided_by = $2, decided_at = now()
        WHERE id = $1 AND status = 'draft' OR (id = $1 AND status = 'failed' AND campaign_id IS NULL)`,
      [id, userId],
    );
    return r.rowCount
      ? { ok: true, message: "破棄しました。" }
      : { ok: false, message: "破棄できません（もう作った、または途中まで作ってあるものは、セラーセントラルで止めてください）。" };
  });
}

/**
 * 承認して作る。代表が押したときだけ呼ぶ（ルール4）。途中で失敗したら、作れたところまで残して failed にする
 */
export async function createFromDraft(userId: number, id: number, config: AdsConfig | null = adsConfigFromEnv(), f: Fetch = fetch, now: Date = new Date()): Promise<{ ok: boolean; message: string }> {
  const actor: Actor = { kind: "user", userId };
  const [d] = await query<{
    targeting: "auto" | "manual";
    name: string;
    daily_budget: number;
    default_bid: number;
    keywords: DraftKeyword[];
    keywords_done: string[];
    status: string;
    campaign_id: string | null;
    ad_group_id: string | null;
    ad_id: string | null;
    seller_sku: string;
    active: boolean;
    ad_product: "sp" | "sb" | "sd";
    tactic: SdTactic | null;
    sd_targets: SdTarget[];
    targets_done: string[];
    asin: string;
    sb_format: SbFormat | null;
    brand_entity_id: string | null;
    brand_name: string | null;
    headline: string | null;
    landing_url: string | null;
    video_asset_id: string | null;
    video_asset_version: string | null;
    logo_asset_id: string | null;
    logo_asset_version: string | null;
    landing_type: SbLandingType | null;
    sb_asins: string[];
    sb_cards: SbCard[];
  }>(
    `SELECT d.targeting, d.name, d.daily_budget, d.default_bid, d.keywords, d.keywords_done, d.status, d.campaign_id, d.ad_group_id, d.ad_id, l.seller_sku, l.active,
            d.ad_product, d.tactic, d.sd_targets, d.targets_done, l.asin,
            d.sb_format, d.brand_entity_id, d.brand_name, d.headline, d.landing_url, d.video_asset_id, d.video_asset_version, d.logo_asset_id, d.logo_asset_version,
            d.landing_type, d.sb_asins, d.sb_cards
       FROM core.ad_campaign_drafts d JOIN core.amazon_listings l ON l.id = d.listing_id WHERE d.id = $1`,
    [id],
  );
  if (!d || !["draft", "failed"].includes(d.status)) return { ok: false, message: "この下書きはもう決まっています。画面を読み直してください。" };
  if (!d.active) return { ok: false, message: "広告する出品が使われていません。" };
  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };
  const access = await getAdsAccess(config, actor, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。設定 → Amazon 広告で選んでください。" };
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };

  const set = (sql: string, params: unknown[]) => withActor(actor, (c) => c.query(sql, params));
  const fail = async (error: string) => {
    await set(`UPDATE core.ad_campaign_drafts SET status = 'failed', error = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [id, error.slice(0, 300), userId]);
    return { ok: false, message: `作れませんでした：${error}（作れたところまでは残しました。「やり直す」で続きから作ります）` };
  };
  const step = async <T,>(fn: () => Promise<T>): Promise<T | { error: string }> => {
    try {
      return await fn();
    } catch (e) {
      return { error: e instanceof AdsError ? e.message : "広告 API につながりませんでした。" };
    }
  };

  if (d.ad_product === "sd") return createSdSteps(id, d, call, actor, userId, set, fail, step, f, now);
  if (d.ad_product === "sb") return createSbSteps(id, d, call, userId, set, fail, step, f, now);

  let campaignId = d.campaign_id;
  if (!campaignId) {
    const r = await step(() => createV1(call, "campaigns", createCampaignBody({ name: d.name, targeting: d.targeting, dailyBudget: d.daily_budget }, now), f));
    if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
    const got = createdId(r, "campaign", "campaignId");
    if (!got.ok) return fail(`キャンペーン：${got.error}`);
    campaignId = got.id;
    await set(`UPDATE core.ad_campaign_drafts SET campaign_id = $2 WHERE id = $1`, [id, campaignId]);
    // 写しにも入れる（細かいところは次の読み込みで Amazon から読み直す）
    await set(
      `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting) VALUES ($1, 'sp', $2, 'ENABLED', $3, $4) ON CONFLICT (campaign_id) DO NOTHING`,
      [campaignId, d.name, d.daily_budget, d.targeting],
    );
  }
  let adGroupId = d.ad_group_id;
  if (!adGroupId) {
    const r = await step(() => createV1(call, "adGroups", createAdGroupBody(campaignId!, `${d.name} グループ`, d.default_bid), f));
    if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
    const got = createdId(r, "adGroup", "adGroupId");
    if (!got.ok) return fail(`広告グループ：${got.error}`);
    adGroupId = got.id;
    await set(`UPDATE core.ad_campaign_drafts SET ad_group_id = $2 WHERE id = $1`, [id, adGroupId]);
  }
  if (!d.ad_id) {
    const r = await step(() => createV1(call, "ads", createAdBody(adGroupId!, d.seller_sku), f));
    if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
    const got = createdId(r, "ad", "adId");
    if (!got.ok) return fail(`広告：${got.error}`);
    await set(`UPDATE core.ad_campaign_drafts SET ad_id = $2 WHERE id = $1`, [id, got.id]);
  }
  if (d.targeting === "manual") {
    const key = (k: DraftKeyword) => `${k.matchType}:${k.keyword}`;
    const done = new Set(d.keywords_done);
    const todo = d.keywords.filter((k) => !done.has(key(k)));
    if (todo.length > 0) {
      const r = await step(() => createTargets(call, createKeywordsBody(adGroupId!, todo, d.default_bid), f));
      if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
      const t = createdTargets(r);
      for (const i of t.done) if (todo[i]) done.add(key(todo[i]));
      await set(`UPDATE core.ad_campaign_drafts SET keywords_done = $2 WHERE id = $1`, [id, JSON.stringify([...done])]);
      if (t.error) return fail(`キーワード（${todo.length - t.done.length}件）：${t.error}`);
    }
  }
  await set(`UPDATE core.ad_campaign_drafts SET status = 'created', error = NULL, decided_by = $2, decided_at = now() WHERE id = $1`, [id, userId]);
  return { ok: true, message: "広告を作りました。中身は次の読み込み（最大6時間）で、ほかの広告と同じように見えるようになります。" };
}

/** 機種のおすすめキーワード（Amazon の広告 API から。読むだけ） */
export async function recommendKeywords(
  userId: number,
  listingId: number,
  config: AdsConfig | null = adsConfigFromEnv(),
  f: Fetch = fetch,
): Promise<{ ok: true; keywords: KeywordRec[] } | { ok: false; message: string }> {
  const [l] = await query<{ asin: string }>(`SELECT asin FROM core.amazon_listings WHERE id = $1 AND active`, [listingId]);
  if (!l) return { ok: false, message: "その出品は見つからないか、使っていません。" };
  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };
  const access = await getAdsAccess(config, { kind: "user", userId }, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。" };
  try {
    const body = await keywordRecommendations({ accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId }, keywordRecRequest(l.asin), f);
    const keywords = parseKeywordRecs(body);
    return keywords.length > 0 ? { ok: true, keywords } : { ok: false, message: "おすすめのキーワードがありませんでした。" };
  } catch (e) {
    return { ok: false, message: e instanceof AdsError ? e.message : "広告 API につながりませんでした。" };
  }
}

type Setter = (sql: string, params: unknown[]) => Promise<unknown>;
type Stepper = <T>(fn: () => Promise<T>) => Promise<T | { error: string }>;
const stepError = (r: unknown): string | null =>
  r && typeof r === "object" && !Array.isArray(r) && "error" in r && typeof (r as { error: unknown }).error === "string" ? (r as { error: string }).error : null;

/** SD：キャンペーン → 広告グループ → 広告 → ターゲット（従来の SD の API） */
async function createSdSteps(
  id: number,
  d: { name: string; daily_budget: number; default_bid: number; tactic: SdTactic | null; sd_targets: SdTarget[]; targets_done: string[]; campaign_id: string | null; ad_group_id: string | null; ad_id: string | null; seller_sku: string },
  call: { accessToken: string; clientId: string; profileId: string },
  _actor: Actor,
  userId: number,
  set: Setter,
  fail: (e: string) => Promise<{ ok: boolean; message: string }>,
  step: Stepper,
  f: Fetch,
  now: Date,
): Promise<{ ok: boolean; message: string }> {
  if (!d.tactic) return fail("SD の狙い方がありません");
  let campaignId = d.campaign_id;
  if (!campaignId) {
    const r = await step(() => createSd(call, "campaigns", sdCampaignBody({ name: d.name, tactic: d.tactic!, dailyBudget: d.daily_budget }, todayJst(now)), f));
    const se = stepError(r);
    if (se) return fail(se);
    const got = sdCreatedIds(r, "campaignId");
    if (!got.ids[0]) return fail(`キャンペーン：${got.error ?? "ID が読めませんでした"}`);
    campaignId = got.ids[0];
    await set(`UPDATE core.ad_campaign_drafts SET campaign_id = $2 WHERE id = $1`, [id, campaignId]);
    await set(
      `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, cost_type) VALUES ($1, 'sd', $2, 'ENABLED', $3, 'cpc') ON CONFLICT (campaign_id) DO NOTHING`,
      [campaignId, d.name, d.daily_budget],
    );
  }
  let adGroupId = d.ad_group_id;
  if (!adGroupId) {
    const r = await step(() => createSd(call, "adGroups", sdAdGroupBody(campaignId!, `${d.name} グループ`, d.default_bid), f));
    const se = stepError(r);
    if (se) return fail(se);
    const got = sdCreatedIds(r, "adGroupId");
    if (!got.ids[0]) return fail(`広告グループ：${got.error ?? "ID が読めませんでした"}`);
    adGroupId = got.ids[0];
    await set(`UPDATE core.ad_campaign_drafts SET ad_group_id = $2 WHERE id = $1`, [id, adGroupId]);
  }
  if (!d.ad_id) {
    const r = await step(() => createSd(call, "productAds", sdProductAdBody(campaignId!, adGroupId!, d.seller_sku), f));
    const se = stepError(r);
    if (se) return fail(se);
    const got = sdCreatedIds(r, "adId");
    if (!got.ids[0]) return fail(`広告：${got.error ?? "ID が読めませんでした"}`);
    await set(`UPDATE core.ad_campaign_drafts SET ad_id = $2 WHERE id = $1`, [id, got.ids[0]]);
  }
  const done = new Set(d.targets_done);
  const todo = d.sd_targets.filter((t) => !done.has(sdTargetKey(t)));
  if (todo.length > 0) {
    const r = await step(() => createSd(call, "targets", sdTargetsBody(adGroupId!, todo, d.default_bid), f));
    const se = stepError(r);
    if (se) return fail(se);
    const got = sdCreatedIds(r, "targetId");
    got.ids.forEach((tid, i) => {
      if (tid && todo[i]) done.add(sdTargetKey(todo[i]));
    });
    await set(`UPDATE core.ad_campaign_drafts SET targets_done = $2 WHERE id = $1`, [id, JSON.stringify([...done])]);
    if (got.error) return fail(`ターゲット：${got.error}`);
  }
  await set(`UPDATE core.ad_campaign_drafts SET status = 'created', error = NULL, decided_by = $2, decided_at = now() WHERE id = $1`, [id, userId]);
  return { ok: true, message: "SD の広告を作りました。中身は次の読み込み（最大6時間）で、ほかの広告と同じように見えるようになります。" };
}

/** SB：キャンペーン（ブランド）→ 広告グループ → 広告（動画・コレクション・ストアスポットライト）→ キーワード（Ads API v1） */
async function createSbSteps(
  id: number,
  d: {
    name: string; daily_budget: number; default_bid: number; keywords: DraftKeyword[]; keywords_done: string[];
    campaign_id: string | null; ad_group_id: string | null; ad_id: string | null; asin: string;
    sb_format: SbFormat | null; brand_entity_id: string | null; brand_name: string | null; headline: string | null; landing_url: string | null;
    video_asset_id: string | null; video_asset_version: string | null; logo_asset_id: string | null; logo_asset_version: string | null;
    landing_type: SbLandingType | null; sb_asins: string[]; sb_cards: SbCard[];
  },
  call: { accessToken: string; clientId: string; profileId: string },
  userId: number,
  set: Setter,
  fail: (e: string) => Promise<{ ok: boolean; message: string }>,
  step: Stepper,
  f: Fetch,
  now: Date,
): Promise<{ ok: boolean; message: string }> {
  if (!d.sb_format || !d.brand_entity_id || !d.brand_name) return fail("SB のブランドがありません");
  const isVideo = d.sb_format === "video" || d.sb_format === "brand_video";
  if (isVideo && (!d.video_asset_id || !d.video_asset_version)) return fail("SB の動画がありません");
  let campaignId = d.campaign_id;
  if (!campaignId) {
    const r = await step(() => createV1(call, "campaigns", sbCampaignBody({ name: d.name, dailyBudget: d.daily_budget, brandEntityId: d.brand_entity_id! }, now), f));
    const se = stepError(r);
    if (se) return fail(se);
    const got = createdId(r, "campaign", "campaignId");
    if (!got.ok) return fail(`キャンペーン：${got.error}`);
    campaignId = got.id;
    await set(`UPDATE core.ad_campaign_drafts SET campaign_id = $2 WHERE id = $1`, [id, campaignId]);
    await set(
      `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, cost_type) VALUES ($1, 'sb', $2, 'ENABLED', $3, 'cpc') ON CONFLICT (campaign_id) DO NOTHING`,
      [campaignId, d.name, d.daily_budget],
    );
  }
  let adGroupId = d.ad_group_id;
  if (!adGroupId) {
    const r = await step(() => createV1(call, "adGroups", sbAdGroupBody(campaignId!, `${d.name} グループ`), f));
    const se = stepError(r);
    if (se) return fail(se);
    const got = createdId(r, "adGroup", "adGroupId");
    if (!got.ok) return fail(`広告グループ：${got.error}`);
    adGroupId = got.id;
    await set(`UPDATE core.ad_campaign_drafts SET ad_group_id = $2 WHERE id = $1`, [id, adGroupId]);
  }
  if (!d.ad_id) {
    const logo = d.logo_asset_id && d.logo_asset_version ? { assetId: d.logo_asset_id, version: d.logo_asset_version } : null;
    const body = sbAdBody(
      adGroupId,
      {
        name: d.name,
        format: d.sb_format,
        brandName: d.brand_name,
        video: d.video_asset_id && d.video_asset_version ? { assetId: d.video_asset_id, version: d.video_asset_version } : null,
        logo,
        headline: d.headline,
        landingUrl: d.landing_url,
        landingType: d.landing_type,
        asins: d.sb_asins,
        cards: d.sb_cards,
      },
      d.asin,
    );
    const r = await step(() => createV1(call, "ads", body, f));
    const se = stepError(r);
    if (se) return fail(se);
    const got = createdId(r, "ad", "adId");
    if (!got.ok) return fail(`広告：${got.error}`);
    await set(`UPDATE core.ad_campaign_drafts SET ad_id = $2 WHERE id = $1`, [id, got.id]);
  }
  const key = (k: DraftKeyword) => `${k.matchType}:${k.keyword}`;
  const done = new Set(d.keywords_done);
  const todo = d.keywords.filter((k) => !done.has(key(k)));
  if (todo.length > 0) {
    const r = await step(() => createTargets(call, sbKeywordsBody(adGroupId!, todo, d.default_bid), f));
    const se = stepError(r);
    if (se) return fail(se);
    const t = createdTargets(r);
    for (const i of t.done) if (todo[i]) done.add(key(todo[i]));
    await set(`UPDATE core.ad_campaign_drafts SET keywords_done = $2 WHERE id = $1`, [id, JSON.stringify([...done])]);
    if (t.error) return fail(`キーワード（${todo.length - t.done.length}件）：${t.error}`);
  }
  await set(`UPDATE core.ad_campaign_drafts SET status = 'created', error = NULL, decided_by = $2, decided_at = now() WHERE id = $1`, [id, userId]);
  return { ok: true, message: "SB の広告を作りました。Amazon の審査が通ると配信が始まります。中身は次の読み込み（最大6時間）で見えるようになります。" };
}

export type SbAssets = { brands: BrandOption[]; videos: AssetOption[]; logos: AssetOption[] };

/** SB に使うブランドと、クリエイティブアセットの動画・ロゴ（Amazon の広告 API から。読むだけ） */
export async function loadSbAssets(userId: number, config: AdsConfig | null = adsConfigFromEnv(), f: Fetch = fetch): Promise<({ ok: true } & SbAssets) | { ok: false; message: string }> {
  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };
  const access = await getAdsAccess(config, { kind: "user", userId }, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。" };
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };
  try {
    const [b, v, l] = await Promise.all([listBrands(call, f), searchAssets(call, assetSearchBody("video"), f), searchAssets(call, assetSearchBody("logo"), f)]);
    const brands = parseBrands(b);
    if (brands.length === 0) return { ok: false, message: "ブランドが見つかりません。SB はブランド登録が要ります。" };
    return { ok: true, brands, videos: parseAssets(v), logos: parseAssets(l) };
  } catch (e) {
    return { ok: false, message: e instanceof AdsError ? e.message : "広告 API につながりませんでした。" };
  }
}
