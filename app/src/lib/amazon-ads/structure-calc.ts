// 広告の中身（キャンペーン・広告グループ・広告・ターゲット）の読み取りの決め方（DB・通信を使わない）。
//   ・SP・SB は Ads API v1（/adsApi/v1/query/…）、SD は従来の SD の API（/sd/…）の返事を、同じ形にそろえる
//   ・入札額・予算は円の整数（四捨五入）。状態は大文字（ENABLED・PAUSED・ARCHIVED）にそろえる
//   ・形のおかしいものは数えて捨てる
import type { AdProduct } from "@/lib/amazon-ads/calc";
import { isSellerSku } from "@/lib/amazon/seller-sku";

export type AdState = "ENABLED" | "PAUSED" | "ARCHIVED";

export type CampaignInfo = {
  campaignId: string;
  name: string;
  state: AdState;
  dailyBudget: number | null;
  deliveryStatus: string | null;
  targeting: "auto" | "manual" | null;
  costType: string | null;
};
export type AdGroupInfo = { adGroupId: string; campaignId: string; name: string; state: AdState; defaultBid: number | null };
export type AdInfo = { adId: string; adGroupId: string; campaignId: string; state: AdState; asins: string[]; sellerSkus: string[] };
export type TargetType = "keyword" | "product" | "category" | "theme" | "audience" | "other";
export type TargetInfo = {
  targetId: string;
  campaignId: string;
  adGroupId: string | null;
  level: "campaign" | "ad_group";
  targetType: TargetType;
  negative: boolean;
  matchType: string | null;
  expression: string;
  state: AdState;
  bid: number | null;
};

export const V1_PRODUCT: Record<"sp" | "sb", string> = { sp: "SPONSORED_PRODUCTS", sb: "SPONSORED_BRANDS" };
/** Ads API v1 の1回で読む件数の上限（種類と資源で違う） */
export const V1_MAX_RESULTS: Record<"sp" | "sb", Record<V1Resource, number>> = {
  sp: { campaigns: 1000, adGroups: 1000, ads: 1000, targets: 1000 },
  sb: { campaigns: 100, adGroups: 100, ads: 100, targets: 1000 },
};
export type V1Resource = "campaigns" | "adGroups" | "ads" | "targets";

/** Ads API v1 の query の中身：配信中・一時停止だけ */
export function v1QueryBody(product: "sp" | "sb", resource: V1Resource, nextToken: string | null): Record<string, unknown> {
  const body: Record<string, unknown> = {
    adProductFilter: { include: [V1_PRODUCT[product]] },
    stateFilter: { include: ["ENABLED", "PAUSED"] },
    maxResults: V1_MAX_RESULTS[product][resource],
  };
  if (nextToken) body.nextToken = nextToken;
  return body;
}

const ID = /^[0-9]{1,30}$/;
const ASIN = /^B0[0-9A-Z]{8}$/;
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const idOf = (v: unknown): string | null => {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
  return ID.test(s) ? s : null;
};
const str = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);
const yen = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
export function normState(v: unknown): AdState | null {
  const s = typeof v === "string" ? v.toUpperCase() : "";
  return s === "ENABLED" || s === "PAUSED" || s === "ARCHIVED" ? s : null;
}

/** v1 の予算（毎日・金額）。見つからなければ null */
function v1DailyBudget(budgets: unknown): number | null {
  if (!Array.isArray(budgets)) return null;
  for (const b of budgets) {
    const o = obj(b);
    if (o.recurrenceTimePeriod !== undefined && o.recurrenceTimePeriod !== "DAILY") continue;
    const m = obj(obj(obj(o.budgetValue).monetaryBudgetValue).monetaryBudget);
    const v = yen(m.value);
    if (v !== null) return v;
  }
  return null;
}

export function parseV1Campaigns(list: unknown, product: "sp" | "sb"): { rows: CampaignInfo[]; skipped: number } {
  const rows: CampaignInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const campaignId = idOf(o.campaignId);
    const name = str(o.name, 300);
    const state = normState(o.state);
    if (!campaignId || !name || !state) {
      skipped += 1;
      continue;
    }
    const auto = obj(o.autoCreationSettings).autoCreateTargets;
    rows.push({
      campaignId,
      name,
      state,
      dailyBudget: v1DailyBudget(o.budgets),
      deliveryStatus: str(obj(o.status).deliveryStatus, 30),
      targeting: product === "sp" && typeof auto === "boolean" ? (auto ? "auto" : "manual") : null,
      costType: str(o.costType, 20),
    });
  }
  return { rows, skipped };
}

export function parseV1AdGroups(list: unknown): { rows: AdGroupInfo[]; skipped: number } {
  const rows: AdGroupInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const adGroupId = idOf(o.adGroupId);
    const campaignId = idOf(o.campaignId);
    const name = str(o.name, 300);
    const state = normState(o.state);
    if (!adGroupId || !campaignId || !name || !state) {
      skipped += 1;
      continue;
    }
    rows.push({ adGroupId, campaignId, name, state, defaultBid: yen(obj(o.bid).defaultBid) });
  }
  return { rows, skipped };
}

/** 広告の中の ASIN と出品者 SKU を拾う（SP は productCreative、SB は componentCreative の奥にある） */
export function productsIn(creative: unknown): { asins: string[]; sellerSkus: string[] } {
  const asins = new Set<string>();
  const skus = new Set<string>();
  const walk = (v: unknown, depth: number) => {
    if (depth > 12 || asins.size > 100) return;
    if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
    if (!v || typeof v !== "object") {
      if (typeof v === "string" && ASIN.test(v)) asins.add(v);
      return;
    }
    const o = v as Record<string, unknown>;
    if (typeof o.productId === "string") {
      if (o.productIdType === "SKU" && isSellerSku(o.productId)) skus.add(o.productId);
      if (o.productIdType === "ASIN" && ASIN.test(o.productId)) asins.add(o.productId);
    }
    if (typeof o.resolvedProductId === "string" && o.resolvedProductIdType === "ASIN" && ASIN.test(o.resolvedProductId)) asins.add(o.resolvedProductId);
    for (const [k, x] of Object.entries(o)) if (k !== "productId") walk(x, depth + 1);
  };
  walk(creative, 0);
  return { asins: [...asins].slice(0, 100), sellerSkus: [...skus].slice(0, 100) };
}

export function parseV1Ads(list: unknown): { rows: AdInfo[]; skipped: number } {
  const rows: AdInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const adId = idOf(o.adId);
    const adGroupId = idOf(o.adGroupId);
    const campaignId = idOf(o.campaignId);
    const state = normState(o.state);
    if (!adId || !adGroupId || !campaignId || !state) {
      skipped += 1;
      continue;
    }
    rows.push({ adId, adGroupId, campaignId, state, ...productsIn(o.creative) });
  }
  return { rows, skipped };
}

/** v1 のターゲットの中身を、種類・マッチの仕方・中身の文字にする */
function v1TargetDetail(details: unknown): { targetType: TargetType; matchType: string | null; expression: string } | null {
  const d = obj(details);
  const kw = obj(d.keywordTarget);
  if (typeof kw.keyword === "string") return { targetType: "keyword", matchType: str(kw.matchType, 60), expression: kw.keyword.slice(0, 500) };
  const pr = obj(d.productTarget);
  const pid = obj(pr.product).productId;
  if (typeof pid === "string") return { targetType: "product", matchType: str(pr.matchType, 60), expression: pid.slice(0, 500) };
  const th = obj(d.themeTarget);
  if (typeof th.matchType === "string") return { targetType: "theme", matchType: th.matchType.slice(0, 60), expression: th.matchType.slice(0, 500) };
  const cat = obj(d.productCategoryTarget);
  if (Object.keys(cat).length > 0) return { targetType: "category", matchType: null, expression: JSON.stringify(cat).slice(0, 500) };
  const keys = Object.keys(d);
  return keys.length > 0 ? { targetType: "other", matchType: null, expression: JSON.stringify(d).slice(0, 500) } : null;
}

export function parseV1Targets(list: unknown): { rows: TargetInfo[]; skipped: number } {
  const rows: TargetInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const targetId = idOf(o.targetId);
    const campaignId = idOf(o.campaignId);
    const adGroupId = idOf(o.adGroupId);
    const state = normState(o.state);
    const detail = v1TargetDetail(o.targetDetails);
    const level = o.targetLevel === "CAMPAIGN" ? "campaign" : "ad_group";
    if (!targetId || !campaignId || !state || !detail || (level === "ad_group" && !adGroupId)) {
      skipped += 1;
      continue;
    }
    rows.push({
      targetId,
      campaignId,
      adGroupId: level === "ad_group" ? adGroupId : null,
      level,
      negative: o.negative === true,
      state,
      bid: yen(obj(o.bid).bid),
      ...detail,
    });
  }
  return { rows, skipped };
}

// ---------- SD（従来の API） ----------

export function parseSdCampaigns(list: unknown): { rows: CampaignInfo[]; skipped: number } {
  const rows: CampaignInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const campaignId = idOf(o.campaignId);
    const name = str(o.name, 300);
    const state = normState(o.state);
    if (!campaignId || !name || !state) {
      skipped += 1;
      continue;
    }
    rows.push({
      campaignId,
      name,
      state,
      dailyBudget: o.budgetType === undefined || o.budgetType === "daily" ? yen(o.budget) : null,
      deliveryStatus: str(o.servingStatus, 30),
      targeting: null,
      costType: str(o.costType, 20),
    });
  }
  return { rows, skipped };
}

export function parseSdAdGroups(list: unknown): { rows: AdGroupInfo[]; skipped: number } {
  const rows: AdGroupInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const adGroupId = idOf(o.adGroupId);
    const campaignId = idOf(o.campaignId);
    const name = str(o.name, 300);
    const state = normState(o.state);
    if (!adGroupId || !campaignId || !name || !state) {
      skipped += 1;
      continue;
    }
    rows.push({ adGroupId, campaignId, name, state, defaultBid: yen(o.defaultBid) });
  }
  return { rows, skipped };
}

export function parseSdProductAds(list: unknown): { rows: AdInfo[]; skipped: number } {
  const rows: AdInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const adId = idOf(o.adId);
    const adGroupId = idOf(o.adGroupId);
    const campaignId = idOf(o.campaignId);
    const state = normState(o.state);
    if (!adId || !adGroupId || !campaignId || !state) {
      skipped += 1;
      continue;
    }
    rows.push({
      adId,
      adGroupId,
      campaignId,
      state,
      asins: typeof o.asin === "string" && ASIN.test(o.asin) ? [o.asin] : [],
      sellerSkus: typeof o.sku === "string" && isSellerSku(o.sku) ? [o.sku] : [],
    });
  }
  return { rows, skipped };
}

/** SD のターゲットの式（[{type, value}]）を種類と文字にする */
function sdTargetDetail(expression: unknown): { targetType: TargetType; expression: string } | null {
  if (!Array.isArray(expression) || expression.length === 0) return null;
  const first = obj(expression[0]);
  const t = typeof first.type === "string" ? first.type : "";
  const targetType: TargetType =
    t === "asinSameAs" || t === "asinExpandedFrom"
      ? "product"
      : t.startsWith("asinCategory") || t.startsWith("asinBrand")
        ? "category"
        : t === "audience" || t === "views" || t === "purchases" || t === "audienceSameAs"
          ? "audience"
          : "other";
  const text = targetType === "product" && typeof first.value === "string" ? first.value : JSON.stringify(expression);
  return { targetType, expression: text.slice(0, 500) };
}

export function parseSdTargets(list: unknown): { rows: TargetInfo[]; skipped: number } {
  const rows: TargetInfo[] = [];
  let skipped = 0;
  for (const x of Array.isArray(list) ? list : []) {
    const o = obj(x);
    const targetId = idOf(o.targetId);
    const campaignId = idOf(o.campaignId);
    const adGroupId = idOf(o.adGroupId);
    const state = normState(o.state);
    const detail = sdTargetDetail(o.expression);
    if (!targetId || !campaignId || !adGroupId || !state || !detail) {
      skipped += 1;
      continue;
    }
    rows.push({
      targetId,
      campaignId,
      adGroupId,
      level: "ad_group",
      negative: false,
      matchType: str(o.expressionType, 60),
      state,
      bid: yen(o.bid),
      ...detail,
    });
  }
  return { rows, skipped };
}

/** SD の一覧を1回で読む件数（これより少なければ最後のページ） */
export const SD_PAGE = 100;

export type StructureCounts = { campaigns: number; adGroups: number; ads: number; targets: number; skipped: number };

/** 中身を読み直す間隔（時間）。実績の読み込み（3時間おき）のついでに、これより古ければ読む */
export const STRUCTURE_REFRESH_HOURS = 6;

export function structureDue(lastSyncedAt: Date | null, now: Date): boolean {
  return !lastSyncedAt || now.getTime() - lastSyncedAt.getTime() >= STRUCTURE_REFRESH_HOURS * 3_600_000 - 5 * 60_000;
}

export type { AdProduct };
