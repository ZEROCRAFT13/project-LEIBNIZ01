import "server-only";
import { adsConfigFromEnv, type AdsConfig } from "@/lib/amazon-ads/calc";
import { AdsError, categoryRecommendations, createSd, createTargets, createV1, keywordRecommendations, listBrands, productRecommendations, searchAssets, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess } from "@/lib/amazon-ads/connection";
import {
  adChunks,
  createAdBody,
  createdAds,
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
  categoryRecRequest,
  createProductTargetsBody,
  parseCategoryRecs,
  parseProductRecs,
  productRecRequest,
  selfTargets,
  spTargetKey,
  type CategoryRec,
  type ProductRec,
  type SpTarget,
  type SpTargeting,
} from "@/lib/amazon-ads/create-calc";
import { budgetCapStatus, capCheck, subcapCheck, subcapStatus } from "@/lib/amazon-ads/cap";
import type { ExtraGroup } from "@/lib/amazon-ads/create-calc";
import type { Purpose } from "@/lib/amazon-ads/focus-calc";
import type { PickListing } from "@/lib/amazon-ads/listing-picks-calc";
import { mainGroupListings, type SkuRole } from "@/lib/amazon-ads/policy-calc";
import { rivalsForSkus } from "@/lib/amazon-ads/rivals";
import { query, withActor, type Actor } from "@/lib/db";
import { todayJst } from "@/lib/format";

// 新しい広告キャンペーンの作成（仕様書 F14）。下書きを作り、代表が「承認して作成」を押したときだけ広告 API で作る（ルール4）。
//   ・キャンペーン → 広告グループ → 広告 → キーワード の順。作れた ID をそのつど残し、失敗したら続きからやり直せる
//   ・作れたキャンペーンは写し（ad_campaigns）にも入れる。中身の細かいところは次の読み込みで Amazon から読み直す

/** 広告できる出品（登録してある・有効なもの）。シリーズは出品台帳から（機種・セラー SKU・ASIN のどれかが合うもの） */
export async function listAdListings(): Promise<PickListing[]> {
  return query<PickListing>(
    `SELECT l.id::int AS id, s.code AS "skuCode", s.name AS "skuName", l.seller_sku AS "sellerSku", l.asin, l.fulfillment, s.kind,
            coalesce((SELECT a.role FROM core.ad_sku_roles a WHERE a.sku_id = s.id), 'normal') AS role,
            (SELECT r.name FROM core.listing_children c JOIN core.listing_series r ON r.id = c.series_id
              WHERE c.sku_id = s.id OR c.sku = l.seller_sku OR c.asin = l.asin
              ORDER BY (c.sku_id = s.id) DESC NULLS LAST, (c.sku = l.seller_sku) DESC, c.id LIMIT 1) AS "seriesName"
       FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id
      WHERE l.active ORDER BY s.code, l.fulfillment`,
  );
}

type WithListings<T extends { listingId: number }> = Omit<T, "listingIds"> & { listingIds?: number[] };
type Client = { query: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: R[]; rowCount: number | null }> };

/** 広告する出品がすべて登録済みで使っているか */
async function listingsActive(c: Client, ids: number[]): Promise<boolean> {
  const r = await c.query(`SELECT 1 FROM core.amazon_listings WHERE id = ANY($1::bigint[]) AND active`, [ids]);
  return (r.rowCount ?? 0) === ids.length;
}

/** PC と小物（部品の出品）を1つの広告に混ぜていないか（追加設計書 14章：売価が2桁ちがうので、判定・上限がずれる） */
async function mixedKinds(c: Client, ids: number[]): Promise<boolean> {
  const r = await c.query<{ n: number }>(
    `SELECT count(DISTINCT k.kind)::int AS n FROM core.amazon_listings l JOIN core.skus k ON k.id = l.sku_id WHERE l.id = ANY($1::bigint[])`,
    [ids],
  );
  return (r.rows[0]?.n ?? 0) > 1;
}
const MIXED = "PC と小物（部品の出品）は1つの広告に混ぜられません。別々の広告にしてください。";

/** 下書きに出品を並べる（最初のものが listing_id） */
async function insertDraftListings(c: Client, draftId: number, ids: number[]): Promise<void> {
  await c.query(`INSERT INTO core.ad_draft_listings (draft_id, listing_id, position) SELECT $1, x.id, x.n - 1 FROM unnest($2::bigint[]) WITH ORDINALITY AS x(id, n)`, [draftId, ids]);
}

const idsOf = (d: { listingId: number; listingIds?: number[] }) => (d.listingIds && d.listingIds.length > 0 ? d.listingIds : [d.listingId]);

export async function saveDraft(userId: number, d: WithListings<DraftInput>): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  const r = await saveSpDrafts(userId, [d]);
  return r.ok ? { ok: true, id: r.ids[0] } : r;
}

/** SP の下書きをまとめて保存する（Claude が考えたものは、考えの説明と呼び出しの記録も残す）。全部保存するか、何もしない */
export async function saveSpDrafts(
  userId: number,
  drafts: (WithListings<DraftInput> & { aiNote?: string | null; aiCallId?: number | null; purpose?: Purpose | null })[],
): Promise<{ ok: true; ids: number[] } | { ok: false; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    const out: number[] = [];
    for (const d of drafts) {
      const ids = idsOf(d);
      if (!(await listingsActive(c, ids))) return { ok: false as const, message: "見つからないか、使っていない出品があります。" };
      if (await mixedKinds(c, ids)) return { ok: false as const, message: MIXED };
      const spTargets = d.targeting === "product" ? (d.spTargets ?? []) : [];
      if (spTargets.length > 0) {
        // 広告する商品が1つだけなら、その商品そのものは狙えない
        const asins = (await c.query<{ asin: string }>(`SELECT asin FROM core.amazon_listings WHERE id = ANY($1::bigint[])`, [ids])).rows.map((r) => r.asin);
        const self = selfTargets(spTargets, asins);
        if (self.length > 0) return { ok: false as const, message: `広告する商品が1つだけのときは、その商品そのものは狙えません（${self.slice(0, 3).join("、")}）。` };
      }
      const r = await c.query<{ id: number }>(
        `INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sp_targets, ai_note, ai_call_id, created_by, extra_groups, ends_at, purpose)
         VALUES ('sp', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
        [d.targeting, d.name, ids[0], d.dailyBudget, d.defaultBid, JSON.stringify(d.keywords), JSON.stringify(spTargets), d.aiCallId ? (d.aiNote ?? "") || null : null, d.aiCallId ?? null, userId,
         JSON.stringify(d.targeting === "manual" ? (d.extraGroups ?? []).filter((g) => g.listingIds.every((x) => ids.includes(x))) : []), d.endsAt ?? null, d.purpose ?? null],
      );
      const id = Number(r.rows[0].id);
      await insertDraftListings(c, id, ids);
      out.push(id);
    }
    return { ok: true as const, ids: out };
  });
}

/** SD の下書きを保存する（まだ何も作らない） */
export async function saveSdDraft(userId: number, d: WithListings<SdDraftInput>): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  const ids = idsOf(d);
  return withActor({ kind: "user", userId }, async (c) => {
    if (!(await listingsActive(c, ids))) return { ok: false as const, message: "見つからないか、使っていない出品があります。" };
    if (await mixedKinds(c, ids)) return { ok: false as const, message: MIXED };
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, sd_targets, created_by)
       VALUES ('sd', 'manual', $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [d.name, ids[0], d.dailyBudget, d.defaultBid, d.tactic, JSON.stringify(d.targets), userId],
    );
    const id = Number(r.rows[0].id);
    await insertDraftListings(c, id, ids);
    return { ok: true as const, id };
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
    const id = Number(r.rows[0].id);
    await insertDraftListings(c, id, [d.listingId]);
    return { ok: true as const, id };
  });
}

export type DraftRow = {
  id: number;
  /** 追加の広告グループ（SP マニュアル） */
  extraGroups: ExtraGroup[];
  endsAt: Date | null;
  adProduct: "sp" | "sb" | "sd";
  targeting: SpTargeting;
  name: string;
  skuCode: string;
  /** 広告する出品（並び順）。複数のこともある */
  listings: { listingId: number; skuCode: string; sellerSku: string; asin: string; adId: string | null; role: SkuRole }[];
  sellerSku: string;
  asin: string;
  dailyBudget: number;
  defaultBid: number;
  keywords: DraftKeyword[];
  keywordsDone: string[];
  tactic: SdTactic | null;
  sdTargets: SdTarget[];
  /** SP の商品ターゲティングの狙う先 */
  spTargets: SpTarget[];
  targetsDone: string[];
  sbFormat: SbFormat | null;
  /** Claude が考えた下書きなら、その考えの説明（ないこともある）と true */
  aiNote: string | null;
  byAi: boolean;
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
        coalesce((SELECT json_agg(json_build_object('listingId', l2.id, 'role', coalesce((SELECT a.role FROM core.ad_sku_roles a WHERE a.sku_id = s2.id), 'normal'), 'skuCode', s2.code, 'sellerSku', l2.seller_sku, 'asin', l2.asin, 'adId', x.ad_id) ORDER BY x.position)
                    FROM core.ad_draft_listings x JOIN core.amazon_listings l2 ON l2.id = x.listing_id JOIN core.skus s2 ON s2.id = l2.sku_id
                   WHERE x.draft_id = d.id), '[]'::json) AS listings,
        d.daily_budget AS "dailyBudget", d.default_bid AS "defaultBid", d.keywords, d.keywords_done AS "keywordsDone",
        d.tactic, d.sd_targets AS "sdTargets", d.sp_targets AS "spTargets", d.targets_done AS "targetsDone", d.status,
        d.sb_format AS "sbFormat", d.brand_name AS "brandName", d.headline, d.video_asset_id AS "videoAssetId",
        d.sb_asins AS "sbAsins", d.sb_cards AS "sbCards", d.landing_type AS "landingType",
        d.ai_note AS "aiNote", (d.ai_call_id IS NOT NULL) AS "byAi", d.extra_groups AS "extraGroups", d.ends_at AS "endsAt",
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
    targeting: SpTargeting;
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
    sp_targets: SpTarget[];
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
    extra_groups: ExtraGroup[];
    ends_at: Date | null;
    extra_done: Record<string, { adGroupId?: string; ads?: boolean; adsDone?: number[]; keywordsDone?: string[] }>;
  }>(
    `SELECT d.extra_groups, d.ends_at, d.extra_done, d.targeting, d.name, d.daily_budget, d.default_bid, d.keywords, d.keywords_done, d.status, d.campaign_id, d.ad_group_id, d.ad_id, l.seller_sku, l.active,
            d.ad_product, d.tactic, d.sd_targets, d.sp_targets, d.targets_done, l.asin,
            d.sb_format, d.brand_entity_id, d.brand_name, d.headline, d.landing_url, d.video_asset_id, d.video_asset_version, d.logo_asset_id, d.logo_asset_version,
            d.landing_type, d.sb_asins, d.sb_cards
       FROM core.ad_campaign_drafts d JOIN core.amazon_listings l ON l.id = d.listing_id WHERE d.id = $1`,
    [id],
  );
  if (!d || !["draft", "failed"].includes(d.status)) return { ok: false, message: "この下書きはもう決まっています。画面を読み直してください。" };
  if (!d.active) return { ok: false, message: "広告する出品が使われていません。" };
  // 広告する出品（並び順）。並んでいなければ（古い下書き）最初の出品だけ
  const rows = await query<{ listing_id: number; seller_sku: string; active: boolean; ad_id: string | null }>(
    `SELECT x.listing_id, l.seller_sku, l.active, x.ad_id FROM core.ad_draft_listings x JOIN core.amazon_listings l ON l.id = x.listing_id
      WHERE x.draft_id = $1 ORDER BY x.position`,
    [id],
  );
  const listings: AdListing[] = rows.length > 0 ? rows.map((r) => ({ listingId: Number(r.listing_id), sellerSku: r.seller_sku, active: r.active, adId: r.ad_id })) : [];
  if (listings.some((l) => !l.active)) return { ok: false, message: "広告する出品の中に、使われていないものがあります。" };
  // 広告の1日の上限（ルール4）：まだキャンペーンを作っていなければ、作ると上限を超えないか
  if (!d.campaign_id) {
    const cs = await budgetCapStatus();
    const ok = capCheck(cs.cap, cs.used, d.daily_budget);
    if (!ok.ok) return ok;
    // 内訳（PC／小物）の上限も（追加設計書 14章）
    const kinds = await query<{ kind: string }>(
      `SELECT DISTINCT k.kind FROM core.amazon_listings l JOIN core.skus k ON k.id = l.sku_id WHERE l.id = ANY($1::bigint[]) OR l.id = (SELECT listing_id FROM core.ad_campaign_drafts WHERE id = $2)`,
      [listings.map((l) => l.listingId), id],
    );
    const grp = kinds.length > 0 && kinds.every((k) => k.kind === "parts") ? "parts" : "pc";
    const sub = subcapCheck(await subcapStatus(), grp, d.daily_budget);
    if (!sub.ok) return sub;
    if (d.ends_at && d.ends_at.getTime() < Date.now() + 600_000) return { ok: false, message: "終わる日時が近すぎます（過ぎています）。下書きを作り直してください。" };
  }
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

  if (d.ad_product === "sd") return createSdSteps(id, d, listings, call, actor, userId, set, fail, step, f, now);
  if (d.ad_product === "sb") return createSbSteps(id, d, call, userId, set, fail, step, f, now);

  let campaignId = d.campaign_id;
  if (!campaignId) {
    const r = await step(() => createV1(call, "campaigns", createCampaignBody({ name: d.name, targeting: d.targeting, dailyBudget: d.daily_budget, endsAt: d.ends_at }, now), f));
    if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
    const got = createdId(r, "campaign", "campaignId");
    if (!got.ok) return fail(`キャンペーン：${got.error}`);
    campaignId = got.id;
    await set(`UPDATE core.ad_campaign_drafts SET campaign_id = $2 WHERE id = $1`, [id, campaignId]);
    // 写しにも入れる（細かいところは次の読み込みで Amazon から読み直す）
    await set(
      `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting) VALUES ($1, 'sp', $2, 'ENABLED', $3, $4) ON CONFLICT (campaign_id) DO NOTHING`,
      [campaignId, d.name, d.daily_budget, d.targeting === "auto" ? "auto" : "manual"],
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
  {
    // 広告は出品（SKU）ごと。作れていないものだけ作る
    let todo = listings.length > 0 ? listings.filter((l) => !l.adId) : d.ad_id ? [] : [{ listingId: 0, sellerSku: d.seller_sku, active: true, adId: null }];
    // 広告グループを分けた下書きでは、主力（最初の広告グループ）に入れる出品を役割で決める（やり直しでも変わらないように、作れたものも含めて決める）
    if (d.extra_groups.length > 0 && todo.length > 0) {
      const roles = await query<{ listingId: number; role: SkuRole }>(
        `SELECT l.id::int AS "listingId", coalesce(r.role, 'normal') AS role FROM core.amazon_listings l LEFT JOIN core.ad_sku_roles r ON r.sku_id = l.sku_id WHERE l.id = ANY($1::bigint[])`,
        [listings.map((l) => l.listingId)],
      );
      const main = new Set(mainGroupListings(roles, d.extra_groups).map((r) => r.listingId));
      if (listings.length > 0) todo = todo.filter((l) => main.has(l.listingId));
    }
    if (todo.length > 0) {
      const r = await createAdsInChunks(todo, async (part) => {
        const x = await step(() => createV1(call, "ads", createAdBody(adGroupId!, part.map((l) => l.sellerSku)), f));
        return stepError(x) ?? createdAds(x);
      }, (part, ids) => saveAdIds(id, part, ids, set));
      if (r) return fail(r);
    }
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
  // 追加の広告グループ（GPU ごとのスペック指名など）：作れていないところから作る（作れたところは extra_done に残す）
  if (d.targeting === "manual" && d.extra_groups.length > 0) {
    const doneMap = { ...(d.extra_done ?? {}) };
    const save = () => set(`UPDATE core.ad_campaign_drafts SET extra_done = $2 WHERE id = $1`, [id, JSON.stringify(doneMap)]);
    for (const g of d.extra_groups) {
      const st = (doneMap[g.key] ??= {});
      if (!st.adGroupId) {
        const r = await step(() => createV1(call, "adGroups", createAdGroupBody(campaignId!, g.name.slice(0, 120), d.default_bid), f));
        if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
        const got = createdId(r, "adGroup", "adGroupId");
        if (!got.ok) return fail(`広告グループ「${g.name}」：${got.error}`);
        st.adGroupId = got.id;
        await save();
      }
      if (!st.ads) {
        // 途中で失敗しても、作れた出品は adsDone に残し、やり直しで二重に作らない
        const adsTodo = listings.filter((l) => g.listingIds.includes(l.listingId) && !st.adsDone?.includes(l.listingId));
        const r = await createAdsInChunks(adsTodo, async (part) => {
          const x = await step(() => createV1(call, "ads", createAdBody(st.adGroupId!, part.map((l) => l.sellerSku)), f));
          return stepError(x) ?? createdAds(x);
        }, async (part, ids) => {
          st.adsDone = [...(st.adsDone ?? []), ...part.filter((_, i) => ids.has(i)).map((l) => l.listingId)];
          await save();
        });
        if (r) return fail(`広告グループ「${g.name}」の${r}`);
        st.ads = true;
        await save();
      }
      const kkey = (k: DraftKeyword) => `${k.matchType}:${k.keyword}`;
      const kd = new Set(st.keywordsDone ?? []);
      const ktodo = g.keywords.filter((k) => !kd.has(kkey(k)));
      if (ktodo.length > 0) {
        const r = await step(() => createTargets(call, createKeywordsBody(st.adGroupId!, ktodo, d.default_bid), f));
        if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
        const t = createdTargets(r);
        for (const i of t.done) if (ktodo[i]) kd.add(kkey(ktodo[i]));
        st.keywordsDone = [...kd];
        await save();
        if (t.error) return fail(`広告グループ「${g.name}」のキーワード（${ktodo.length - t.done.length}件）：${t.error}`);
      }
    }
  }
  if (d.targeting === "product") {
    // 商品ターゲティング：作れていない狙う先だけ作る（作れたものは targets_done に残す）
    const done = new Set(d.targets_done);
    const todo = d.sp_targets.filter((t) => !done.has(spTargetKey(t)));
    if (todo.length > 0) {
      const r = await step(() => createTargets(call, createProductTargetsBody(adGroupId!, todo, d.default_bid), f));
      if (r && typeof r === "object" && "error" in r && typeof r.error === "string" && !("success" in r)) return fail(r.error);
      const t = createdTargets(r);
      for (const i of t.done) if (todo[i]) done.add(spTargetKey(todo[i]));
      await set(`UPDATE core.ad_campaign_drafts SET targets_done = $2 WHERE id = $1`, [id, JSON.stringify([...done])]);
      if (t.error) return fail(`狙う先（${todo.length - t.done.length}件）：${t.error}`);
    }
  }
  await set(`UPDATE core.ad_campaign_drafts SET status = 'created', error = NULL, decided_by = $2, decided_at = now() WHERE id = $1`, [id, userId]);
  return { ok: true, message: "広告を作りました。中身は次の読み込み（最大6時間）で、ほかの広告と同じように見えるようになります。" };
}

/** 機種のおすすめキーワード（Amazon の広告 API から。読むだけ） */
export async function recommendKeywords(
  userId: number,
  listingId: number | number[],
  config: AdsConfig | null = adsConfigFromEnv(),
  f: Fetch = fetch,
): Promise<{ ok: true; keywords: KeywordRec[] } | { ok: false; message: string }> {
  const ids = Array.isArray(listingId) ? listingId : [listingId];
  const ls = await query<{ asin: string }>(`SELECT asin FROM core.amazon_listings WHERE id = ANY($1::bigint[]) AND active`, [ids]);
  if (ls.length === 0 || ls.length !== ids.length) return { ok: false, message: "見つからないか、使っていない出品があります。" };
  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };
  const access = await getAdsAccess(config, { kind: "user", userId }, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。" };
  try {
    const body = await keywordRecommendations({ accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId }, keywordRecRequest(ls.map((l) => l.asin)), f);
    const keywords = parseKeywordRecs(body);
    return keywords.length > 0 ? { ok: true, keywords } : { ok: false, message: "おすすめのキーワードがありませんでした。" };
  } catch (e) {
    return { ok: false, message: e instanceof AdsError ? e.message : "広告 API につながりませんでした。" };
  }
}

export type ProductTargetRecs = {
  /** Amazon のおすすめの商品（広告 API。使えないときは空） */
  products: ProductRec[];
  /** Amazon のおすすめのカテゴリ（細かいものから） */
  categories: CategoryRec[];
  /** 自社のほかの機種（選んだ出品にない、使っている出品の ASIN） */
  own: { asin: string; skuCode: string; name: string }[];
  /** おすすめを読めなかったときの理由（自社の機種は出す） */
  note: string | null;
};

/** 商品ターゲティングで狙う先の候補（読むだけ。何も作らない） */
export async function recommendProductTargets(
  userId: number,
  listingIds: number[],
  config: AdsConfig | null = adsConfigFromEnv(),
  f: Fetch = fetch,
): Promise<({ ok: true } & ProductTargetRecs) | { ok: false; message: string }> {
  const ls = await query<{ asin: string; sku_id: number }>(`SELECT asin, sku_id::int AS sku_id FROM core.amazon_listings WHERE id = ANY($1::bigint[]) AND active`, [listingIds]);
  if (ls.length === 0 || ls.length !== new Set(listingIds).size) return { ok: false, message: "見つからないか、使っていない出品があります。" };
  const asins = [...new Set(ls.map((l) => l.asin.toUpperCase()))];
  const own = await query<{ asin: string; skuCode: string; name: string }>(
    `SELECT DISTINCT ON (upper(l.asin)) upper(l.asin) AS asin, s.code AS "skuCode", s.name
       FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id
      WHERE l.active AND upper(l.asin) <> ALL($1::text[]) AND upper(l.asin) ~ '^B0[0-9A-Z]{8}$'
        -- 同じ種類（PC なら PC、部品なら部品）の出品だけ
        AND s.kind IN (SELECT s2.kind FROM core.amazon_listings l2 JOIN core.skus s2 ON s2.id = l2.sku_id WHERE l2.id = ANY($2::bigint[]))
      ORDER BY upper(l.asin), l.id LIMIT 100`,
    [asins, listingIds],
  );
  const empty = { products: [] as ProductRec[], categories: [] as CategoryRec[], own };
  if (!config) return { ok: true, ...empty, note: "この環境では広告 API を使えないので、Amazon のおすすめは出せません（本番だけ）。" };
  const access = await getAdsAccess(config, { kind: "user", userId }, f);
  if (!access.ok) return { ok: true, ...empty, note: access.error };
  if (!access.profileId) return { ok: true, ...empty, note: "広告のプロフィール（ストア）を選んでいません。" };
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };
  const errs: string[] = [];
  const read = async <T,>(fn: () => Promise<unknown>, parse: (b: unknown) => T[], label: string): Promise<T[]> => {
    try {
      return parse(await fn());
    } catch (e) {
      errs.push(`${label}：${e instanceof AdsError ? e.message : "広告 API につながりませんでした"}`);
      return [];
    }
  };
  const [products, categories] = await Promise.all([
    read(() => productRecommendations(call, productRecRequest(asins), f), parseProductRecs, "おすすめの商品"),
    read(() => categoryRecommendations(call, categoryRecRequest(asins), f), parseCategoryRecs, "おすすめのカテゴリ"),
  ]);
  const ownSet = new Set(asins);
  // 「当てない相手」に登録した商品は候補に出さない
  const { avoidAsins } = await rivalsForSkus(ls.map((l) => l.sku_id));
  return { ok: true, products: products.filter((p) => !ownSet.has(p.asin) && !avoidAsins.has(p.asin)), categories, own, note: errs.length ? errs.join("／") : null };
}

type AdListing = { listingId: number; sellerSku: string; active: boolean; adId: string | null };

/**
 * 広告を分けて作る。1回ごとに作れた分を残す。一部の出品が断られても、残りは続けて作る（つながらないときだけ、そこで止める）。
 * 全部作れたら null、作れなかったものがあれば理由
 */
async function createAdsInChunks(
  todo: AdListing[],
  send: (part: AdListing[]) => Promise<string | { ids: Map<number, string>; error: string | null }>,
  save: (part: AdListing[], ids: Map<number, string>) => Promise<void>,
): Promise<string | null> {
  let made = 0;
  let error: string | null = null;
  for (const part of adChunks(todo)) {
    const got = await send(part);
    if (typeof got === "string") {
      error = got;
      break;
    }
    await save(part, got.ids);
    made += got.ids.size;
    if (got.ids.size < part.length) error ??= got.error ?? "広告 API の返事から ID が読めませんでした";
  }
  return error === null ? null : `広告（${todo.length - made}件）：${error}`;
}

/** 作れた広告の ID を出品ごとに残す。下書きの ad_id（最初に作れた広告）も入れる */
async function saveAdIds(draftId: number, part: AdListing[], ids: Map<number, string>, set: Setter): Promise<void> {
  const made = part.flatMap((l, i) => (ids.has(i) ? [{ listingId: l.listingId, adId: ids.get(i)! }] : []));
  if (made.length === 0) return;
  await set(
    `UPDATE core.ad_draft_listings t SET ad_id = x.ad_id FROM unnest($2::bigint[], $3::text[]) AS x(listing_id, ad_id)
      WHERE t.draft_id = $1 AND t.listing_id = x.listing_id AND t.ad_id IS NULL`,
    [draftId, made.map((m) => m.listingId), made.map((m) => m.adId)],
  );
  await set(`UPDATE core.ad_campaign_drafts SET ad_id = $2 WHERE id = $1 AND ad_id IS NULL`, [draftId, made[0].adId]);
}

type Setter = (sql: string, params: unknown[]) => Promise<unknown>;
type Stepper = <T>(fn: () => Promise<T>) => Promise<T | { error: string }>;
const stepError = (r: unknown): string | null =>
  r && typeof r === "object" && !Array.isArray(r) && "error" in r && typeof (r as { error: unknown }).error === "string" ? (r as { error: string }).error : null;

/** SD：キャンペーン → 広告グループ → 広告 → ターゲット（従来の SD の API） */
async function createSdSteps(
  id: number,
  d: { name: string; daily_budget: number; default_bid: number; tactic: SdTactic | null; sd_targets: SdTarget[]; targets_done: string[]; campaign_id: string | null; ad_group_id: string | null; ad_id: string | null; seller_sku: string },
  listings: AdListing[],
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
  {
    const todo = listings.length > 0 ? listings.filter((l) => !l.adId) : d.ad_id ? [] : [{ listingId: 0, sellerSku: d.seller_sku, active: true, adId: null }];
    if (todo.length > 0) {
      const r = await createAdsInChunks(todo, async (part) => {
        const x = await step(() => createSd(call, "productAds", sdProductAdBody(campaignId!, adGroupId!, part.map((l) => l.sellerSku)), f));
        const got = sdCreatedIds(x, "adId");
        return stepError(x) ?? { ids: new Map(got.ids.flatMap((v, i) => (v ? [[i, v] as const] : []))), error: got.error };
      }, (part, ids) => saveAdIds(id, part, ids, set));
      if (r) return fail(r);
    }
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
