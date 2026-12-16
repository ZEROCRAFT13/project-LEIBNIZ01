// 新しい広告キャンペーンの作成の決め方（仕様書 F14）。DB・通信を使わないので、そのままテストできる。
//   ・入力（画面の下書き）を確かめる：名前・予算（100円以上）・入札（2円以上）・キーワード（マニュアルだけ、200件まで）
//   ・Ads API v1 に送る中身（キャンペーン・広告グループ・広告・キーワード）と、返事から作れた ID を取り出す
//   ・形は Amazon が公開している Ads API v1 の仕様（OpenAPI）に合わせた

export type MatchType = "EXACT" | "PHRASE" | "BROAD";
export const MATCH_LABEL: Record<MatchType, string> = { EXACT: "完全一致", PHRASE: "フレーズ一致", BROAD: "部分一致" };
export type DraftKeyword = { keyword: string; matchType: MatchType; bid: number | null };

export const LIMITS = { nameMax: 128, budgetMin: 100, budgetMax: 1_000_000, bidMin: 2, bidMax: 10_000, keywordsMax: 200, keywordMax: 80, listingsMax: 50, recAsinsMax: 20 } as const;

const MATCH_WORDS: Record<string, MatchType> = {
  exact: "EXACT", 完全一致: "EXACT", 完全: "EXACT",
  phrase: "PHRASE", フレーズ一致: "PHRASE", フレーズ: "PHRASE",
  broad: "BROAD", 部分一致: "BROAD", 部分: "BROAD",
};

const intIn = (v: unknown, min: number, max: number): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v.normalize("NFKC").replace(/[,円\s]/g, "")) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/**
 * キーワードの欄を読む。1行に1つ：「キーワード, 一致の種類, 入札（なくてよい）」。
 * 一致の種類は 完全一致／フレーズ一致／部分一致（exact・phrase・broad も可）。省くと完全一致
 */
export function parseKeywordLines(text: string): { ok: true; keywords: DraftKeyword[] } | { ok: false; message: string } {
  const out: DraftKeyword[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const parts = line.split(/[,，\t]/).map((p) => p.trim());
    const keyword = parts[0].normalize("NFKC").replace(/\s+/g, " ").trim();
    if (!keyword || keyword.length > LIMITS.keywordMax) return { ok: false, message: `${i + 1}行目：キーワードは1〜${LIMITS.keywordMax}文字にしてください。` };
    const m = parts[1] ? MATCH_WORDS[parts[1].normalize("NFKC").toLowerCase()] : "EXACT";
    if (!m) return { ok: false, message: `${i + 1}行目：一致の種類は「完全一致」「フレーズ一致」「部分一致」のどれかにしてください。` };
    let bid: number | null = null;
    if (parts[2]) {
      bid = intIn(parts[2], LIMITS.bidMin, LIMITS.bidMax);
      if (bid === null) return { ok: false, message: `${i + 1}行目：入札は ${LIMITS.bidMin}〜${LIMITS.bidMax.toLocaleString("ja-JP")}円の整数にしてください。` };
    }
    if (out.some((k) => k.keyword.toLowerCase() === keyword.toLowerCase() && k.matchType === m)) return { ok: false, message: `${i + 1}行目：「${keyword}」（${MATCH_LABEL[m]}）が重なっています。` };
    out.push({ keyword, matchType: m, bid });
  }
  if (out.length > LIMITS.keywordsMax) return { ok: false, message: `キーワードは${LIMITS.keywordsMax}件までです。` };
  return { ok: true, keywords: out };
}

/** listingIds：広告する出品（SKU）。1つのキャンペーンに複数入れられる（バリエーションの子など）。listingId は最初のもの */
export type DraftInput = { targeting: "auto" | "manual"; name: string; listingId: number; listingIds: number[]; dailyBudget: number; defaultBid: number; keywords: DraftKeyword[] };

/** 広告する出品の並び（重なりは1つに）。空・多すぎる・形のちがうものは null */
export function parseListingIds(v: unknown[]): number[] | null {
  const ids: number[] = [];
  for (const x of v) {
    const n = intIn(x, 1, Number.MAX_SAFE_INTEGER);
    if (n === null) return null;
    if (!ids.includes(n)) ids.push(n);
  }
  return ids.length >= 1 && ids.length <= LIMITS.listingsMax ? ids : null;
}

/** 画面から来た値を確かめる */
export function parseDraftForm(f: {
  targeting: unknown;
  name: unknown;
  listingId: unknown;
  listingIds?: unknown[];
  dailyBudget: unknown;
  defaultBid: unknown;
  keywords: unknown;
}):
  | { ok: true; value: DraftInput }
  | { ok: false; message: string } {
  const targeting = f.targeting === "auto" || f.targeting === "manual" ? f.targeting : null;
  if (!targeting) return { ok: false, message: "オートかマニュアルを選んでください。" };
  const name = typeof f.name === "string" ? f.name.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > LIMITS.nameMax) return { ok: false, message: `キャンペーン名は1〜${LIMITS.nameMax}文字にしてください。` };
  const listingIds = parseListingIds(f.listingIds && f.listingIds.length > 0 ? f.listingIds : [f.listingId]);
  if (!listingIds) return { ok: false, message: `広告する機種（出品）を1〜${LIMITS.listingsMax}個選んでください。` };
  const listingId = listingIds[0];
  const dailyBudget = intIn(f.dailyBudget, LIMITS.budgetMin, LIMITS.budgetMax);
  if (dailyBudget === null) return { ok: false, message: `1日の予算は ${LIMITS.budgetMin}〜${LIMITS.budgetMax.toLocaleString("ja-JP")}円の整数にしてください。` };
  const defaultBid = intIn(f.defaultBid, LIMITS.bidMin, LIMITS.bidMax);
  if (defaultBid === null) return { ok: false, message: `入札は ${LIMITS.bidMin}〜${LIMITS.bidMax.toLocaleString("ja-JP")}円の整数にしてください。` };
  let keywords: DraftKeyword[] = [];
  if (targeting === "manual") {
    const k = parseKeywordLines(typeof f.keywords === "string" ? f.keywords : "");
    if (!k.ok) return k;
    if (k.keywords.length === 0) return { ok: false, message: "マニュアルにはキーワードを1つ以上入れてください。" };
    keywords = k.keywords;
  }
  return { ok: true, value: { targeting, name, listingId, listingIds, dailyBudget, defaultBid, keywords } };
}

/** 名前の決まった形（初期値）：機種 SPオート 2026-12 */
export function defaultCampaignName(skuCode: string, targeting: "auto" | "manual", today: string): string {
  return `${skuCode} SP${targeting === "auto" ? "オート" : "マニュアル"} ${today.slice(0, 7)}`;
}

// ---------- Ads API v1 に送る中身 ----------

const SP = "SPONSORED_PRODUCTS";

/** キャンペーン：オートは Amazon にターゲットを作らせる（autoCreateTargets）。開始は今 */
export function createCampaignBody(d: { name: string; targeting: "auto" | "manual"; dailyBudget: number }, now: Date) {
  return {
    campaigns: [
      {
        adProduct: SP,
        name: d.name,
        state: "ENABLED",
        marketplaceScope: "SINGLE_MARKETPLACE",
        startDateTime: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
        autoCreationSettings: { autoCreateTargets: d.targeting === "auto" },
        budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: d.dailyBudget } } } }],
      },
    ],
  };
}

export function createAdGroupBody(campaignId: string, name: string, defaultBid: number) {
  return { adGroups: [{ adProduct: SP, campaignId, name: name.slice(0, 120), state: "ENABLED", bid: { defaultBid } }] };
}

/** 広告：出品者は出品 SKU で広告する。SKU ごとに1つ（まとめて作る） */
export function createAdBody(adGroupId: string, sellerSkus: string | string[]) {
  return {
    ads: (Array.isArray(sellerSkus) ? sellerSkus : [sellerSkus]).map((sellerSku) => ({
      adGroupId,
      adProduct: SP,
      adType: "PRODUCT_AD",
      state: "ENABLED",
      creative: { productCreative: { productCreativeSettings: { advertisedProduct: { productId: sellerSku, productIdType: "SKU" } } } },
    })),
  };
}

/** 広告をまとめて作った返事：index ごとの広告の ID と、失敗の理由（最初の1つ） */
export function createdAds(body: unknown): { ids: Map<number, string>; error: string | null } {
  const b = (body ?? {}) as Multi;
  const ids = new Map<number, string>();
  for (const s of b.success ?? []) {
    const raw = (s.ad as Record<string, unknown> | undefined)?.adId;
    const id = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : "";
    if (typeof s.index === "number" && /^[0-9]{1,30}$/.test(id)) ids.set(s.index, id);
  }
  const msg = b.error?.[0]?.errors?.[0]?.message;
  return { ids, error: (b.error?.length ?? 0) > 0 ? (typeof msg === "string" ? msg : "作れなかった広告があります").slice(0, 200) : null };
}

export function createKeywordsBody(adGroupId: string, keywords: DraftKeyword[], defaultBid: number) {
  return {
    targets: keywords.map((k) => ({
      adGroupId,
      adProduct: SP,
      negative: false,
      state: "ENABLED",
      targetType: "KEYWORD",
      bid: { bid: k.bid ?? defaultBid },
      targetDetails: { keywordTarget: { keyword: k.keyword, matchType: k.matchType } },
    })),
  };
}

type Multi = { success?: { index?: number; [k: string]: unknown }[]; error?: { index?: number; errors?: { message?: unknown; code?: unknown }[] }[] };

/** 1件だけ作ったときの返事から ID を取り出す。失敗なら理由 */
export function createdId(body: unknown, entity: "campaign" | "adGroup" | "ad", idKey: "campaignId" | "adGroupId" | "adId"): { ok: true; id: string } | { ok: false; error: string } {
  const b = (body ?? {}) as Multi;
  const e = b.success?.[0]?.[entity] as Record<string, unknown> | undefined;
  const raw = e?.[idKey];
  const id = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw : "";
  if (/^[0-9]{1,30}$/.test(id)) return { ok: true, id };
  const msg = b.error?.[0]?.errors?.[0]?.message;
  return { ok: false, error: (typeof msg === "string" ? msg : "広告 API の返事から ID が読めませんでした").slice(0, 200) };
}

/** キーワードをまとめて作った返事：作れた index と、失敗の理由（最初の1つ） */
export function createdTargets(body: unknown): { done: number[]; error: string | null } {
  const b = (body ?? {}) as Multi;
  const done = (b.success ?? []).map((s) => s.index).filter((i): i is number => typeof i === "number");
  const msg = b.error?.[0]?.errors?.[0]?.message;
  return { done, error: (b.error?.length ?? 0) > 0 ? (typeof msg === "string" ? msg : "作れなかったキーワードがあります").slice(0, 200) : null };
}

// ---------- おすすめキーワード（SP、従来の API の v5） ----------

export type KeywordRec = { keyword: string; bids: Partial<Record<MatchType, number>> };

/** 機種の ASIN（複数可。最初の20件まで）から、クリックの多い順に最大100件 */
export function keywordRecRequest(asins: string | string[]) {
  const list = [...new Set(Array.isArray(asins) ? asins : [asins])].slice(0, LIMITS.recAsinsMax);
  return { recommendationType: "KEYWORDS_FOR_ASINS", asins: list, maxRecommendations: 100, sortDimension: "CLICKS", locale: "ja_JP", bidsEnabled: true };
}

/** 返事を読む。おすすめの入札は一致の種類ごと（あれば中央値、なければ bid）。円の整数・2円以上に */
export function parseKeywordRecs(body: unknown): KeywordRec[] {
  const list = (body as { keywordTargetList?: unknown } | null)?.keywordTargetList;
  const out: KeywordRec[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const o = (x ?? {}) as { keyword?: unknown; bidInfo?: unknown; matchType?: unknown; bid?: unknown };
    const keyword = typeof o.keyword === "string" ? o.keyword.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
    if (!keyword || keyword.length > LIMITS.keywordMax) continue;
    let rec = out.find((r) => r.keyword.toLowerCase() === keyword.toLowerCase());
    if (!rec) {
      if (out.length >= 100) continue;
      rec = { keyword, bids: {} };
      out.push(rec);
    }
    const infos = Array.isArray(o.bidInfo) ? o.bidInfo : [{ matchType: o.matchType, bid: o.bid }];
    for (const b of infos) {
      const i = (b ?? {}) as { matchType?: unknown; bid?: unknown; suggestedBid?: { rangeMedian?: unknown } };
      const m = typeof i.matchType === "string" ? (i.matchType.toUpperCase() as MatchType) : null;
      const v = typeof i.suggestedBid?.rangeMedian === "number" ? i.suggestedBid.rangeMedian : typeof i.bid === "number" ? i.bid : null;
      if (m && (m === "EXACT" || m === "PHRASE" || m === "BROAD") && v !== null && Number.isFinite(v) && v > 0)
        rec.bids[m] = Math.min(LIMITS.bidMax, Math.max(LIMITS.bidMin, Math.round(v)));
    }
  }
  return out;
}

// ---------- SD（スポンサーディスプレイ。従来の SD の API） ----------
//   ・T00020＝商品ターゲティング：似ている商品（similarProduct）、指定した ASIN の商品ページ（asinSameAs）
//   ・T00030＝オーディエンス：自分の商品を見た人（views + exactProduct）、似た商品を見た人（views + similarProduct）、
//     自分の商品を買った人（purchases + exactProduct）。さかのぼる日数（lookback）を付ける

export type SdTactic = "T00020" | "T00030";
export type SdTargetKind = "similar_product" | "asin" | "views_exact" | "views_similar" | "purchases_exact";
export type SdTarget = { kind: SdTargetKind; value?: string; lookback?: number };
export const SD_TACTIC_LABEL: Record<SdTactic, string> = { T00020: "商品ターゲティング", T00030: "オーディエンス" };
export const SD_TARGET_LABEL: Record<SdTargetKind, string> = {
  similar_product: "似ている商品のページ",
  asin: "指定した商品のページ",
  views_exact: "自分の商品を見た人",
  views_similar: "似た商品を見た人",
  purchases_exact: "自分の商品を買った人",
};
export const LOOKBACKS = [7, 14, 30, 60, 90, 180, 365] as const;
const TACTIC_OF: Record<SdTargetKind, SdTactic> = {
  similar_product: "T00020",
  asin: "T00020",
  views_exact: "T00030",
  views_similar: "T00030",
  purchases_exact: "T00030",
};

/** SD のターゲットの文字（やり直しで二重に作らないための目印・画面の表示） */
export function sdTargetKey(t: SdTarget): string {
  return t.kind === "asin" ? `asin:${t.value}` : t.lookback ? `${t.kind}:${t.lookback}` : t.kind;
}
export function sdTargetText(t: SdTarget): string {
  return t.kind === "asin" ? `${SD_TARGET_LABEL.asin}（${t.value}）` : t.lookback ? `${SD_TARGET_LABEL[t.kind]}（${t.lookback}日）` : SD_TARGET_LABEL[t.kind];
}

export type SdDraftInput = { name: string; listingId: number; listingIds: number[]; dailyBudget: number; defaultBid: number; tactic: SdTactic; targets: SdTarget[] };

/** SD の下書きの入力を確かめる。狙い方ごとに選べるターゲットだけ */
export function parseSdForm(f: { tactic: unknown; name: unknown; listingId: unknown; listingIds?: unknown[]; dailyBudget: unknown; defaultBid: unknown; kinds: unknown[]; asins: unknown; lookback: unknown }):
  | { ok: true; value: SdDraftInput }
  | { ok: false; message: string } {
  const tactic = f.tactic === "T00020" || f.tactic === "T00030" ? f.tactic : null;
  if (!tactic) return { ok: false, message: "SD の狙い方（商品ターゲティングかオーディエンス）を選んでください。" };
  const base = parseDraftForm({ targeting: "manual", name: f.name, listingId: f.listingId, listingIds: f.listingIds, dailyBudget: f.dailyBudget, defaultBid: f.defaultBid, keywords: "x" });
  if (!base.ok) return base;
  const kinds = [...new Set(f.kinds.filter((k): k is SdTargetKind => typeof k === "string" && k in TACTIC_OF && TACTIC_OF[k as SdTargetKind] === tactic))];
  const targets: SdTarget[] = [];
  if (tactic === "T00030") {
    const lookback = intIn(f.lookback, 1, 365);
    if (lookback === null || !(LOOKBACKS as readonly number[]).includes(lookback)) return { ok: false, message: "さかのぼる日数を選んでください。" };
    for (const k of kinds) targets.push({ kind: k, lookback });
  } else {
    if (kinds.includes("similar_product")) targets.push({ kind: "similar_product" });
    if (kinds.includes("asin")) {
      const asins = [...new Set((typeof f.asins === "string" ? f.asins : "").normalize("NFKC").toUpperCase().split(/[\s,]+/).filter(Boolean))];
      if (asins.length === 0) return { ok: false, message: "指定する商品の ASIN を入れてください。" };
      const bad = asins.find((a) => !/^B0[0-9A-Z]{8}$/.test(a));
      if (bad) return { ok: false, message: `ASIN の形がちがいます：${bad}` };
      if (asins.length > 99) return { ok: false, message: "ASIN は99件までです。" };
      for (const a of asins) targets.push({ kind: "asin", value: a });
    }
  }
  if (targets.length === 0) return { ok: false, message: "狙う相手を1つ以上選んでください。" };
  const { name, listingId, listingIds, dailyBudget, defaultBid } = base.value;
  return { ok: true, value: { name, listingId, listingIds, dailyBudget, defaultBid, tactic, targets } };
}

/** SD のキャンペーン：開始日は今日（日本時間、YYYYMMDD）、毎日の予算、クリック課金 */
export function sdCampaignBody(d: { name: string; tactic: SdTactic; dailyBudget: number }, todayYmd: string) {
  return [{ name: d.name, tactic: d.tactic, startDate: todayYmd.replace(/-/g, ""), state: "enabled", budget: d.dailyBudget, budgetType: "daily", costType: "cpc" }];
}
export function sdAdGroupBody(campaignId: string, name: string, defaultBid: number) {
  return [{ campaignId: Number(campaignId), name: name.slice(0, 120), defaultBid, bidOptimization: "clicks", state: "enabled" }];
}
export function sdProductAdBody(campaignId: string, adGroupId: string, sellerSkus: string | string[]) {
  return (Array.isArray(sellerSkus) ? sellerSkus : [sellerSkus]).map((sku) => ({ campaignId: Number(campaignId), adGroupId: Number(adGroupId), sku, state: "enabled" }));
}

/** ターゲットの式（SD の API の形） */
export function sdExpression(t: SdTarget): unknown[] {
  const lb = { type: "lookback", value: String(t.lookback ?? 30) };
  switch (t.kind) {
    case "similar_product":
      return [{ type: "similarProduct" }];
    case "asin":
      return [{ type: "asinSameAs", value: t.value }];
    case "views_exact":
      return [{ type: "views", value: [{ type: "exactProduct" }, lb] }];
    case "views_similar":
      return [{ type: "views", value: [{ type: "similarProduct" }, lb] }];
    case "purchases_exact":
      return [{ type: "purchases", value: [{ type: "exactProduct" }, lb] }];
  }
}
export function sdTargetsBody(adGroupId: string, targets: SdTarget[], bid: number) {
  return targets.map((t) => ({ adGroupId: Number(adGroupId), state: "enabled", expressionType: "manual", bid, expression: sdExpression(t) }));
}

/** SD の返事（[{code, campaignId など, description}]）から ID を取り出す */
export function sdCreatedIds(body: unknown, idKey: "campaignId" | "adGroupId" | "adId" | "targetId"): { ids: (string | null)[]; error: string | null } {
  const list = Array.isArray(body) ? (body as Record<string, unknown>[]) : [];
  const ids = list.map((r) => {
    const v = r?.[idKey];
    const s = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
    return r?.code === "SUCCESS" && /^[0-9]{1,30}$/.test(s) ? s : null;
  });
  const bad = list.find((r) => r?.code !== "SUCCESS");
  const error = list.length === 0 ? "広告 API の返事が読めませんでした" : bad ? String(bad.description ?? bad.code ?? "作れませんでした").slice(0, 200) : null;
  return { ids, error };
}

// ---------- SB（スポンサーブランド）の動画。Ads API v1 ----------
//   ・video＝動画（見た人は商品ページへ）：動画1本と機種の ASIN
//   ・brand_video＝ブランド動画（見た人はストアへ）：さらにブランドのロゴ・見出し・ストアの URL
//   ・動画・ロゴは Amazon のクリエイティブアセットに登録済みのものを選ぶ（ID と版）

export type SbFormat = "video" | "brand_video" | "collection_manual" | "collection_auto" | "spotlight";
export const SB_FORMAT_LABEL: Record<SbFormat, string> = {
  video: "SB 動画（商品ページへ）",
  brand_video: "SB ブランド動画（ストアへ）",
  collection_manual: "SB コレクション（商品を選ぶ）",
  collection_auto: "SB コレクション（Amazon が選ぶ）",
  spotlight: "SB ストアスポットライト",
};
export const SB_LIMITS = { headlineMax: 50, brandMax: 100, urlMax: 500, collectionMin: 3, collectionMax: 10, cards: 3 } as const;
export type AssetRef = { assetId: string; version: string };
export type SbLandingType = "STORE" | "ASIN_LIST";
export type SbCard = { asin: string; headline: string; url: string };
export type SbDraftInput = {
  format: SbFormat;
  name: string;
  listingId: number;
  dailyBudget: number;
  defaultBid: number;
  keywords: DraftKeyword[];
  brandEntityId: string;
  brandName: string;
  video: AssetRef | null;
  logo: AssetRef | null;
  headline: string | null;
  landingUrl: string | null;
  landingType: SbLandingType | null;
  asins: string[];
  cards: SbCard[];
};

const ASSET_ID_RE = /^[A-Za-z0-9._:-]{1,200}$/;
const ASSET_VER_RE = /^[A-Za-z0-9._:-]{1,60}$/;
const ENTITY_RE = /^[A-Za-z0-9._:-]{1,100}$/;
const STORE_URL_RE = /^https:\/\/www\.amazon\.co\.jp\/stores\/[^\s"'<>]+$/;
const ASIN_RE = /^B0[0-9A-Z]{8}$/;

/** 画面の選択肢の値「ID|版」を読む */
export function parseAssetValue(v: unknown): AssetRef | null {
  if (typeof v !== "string") return null;
  const [assetId, version, ...rest] = v.split("|");
  return rest.length === 0 && assetId && version && ASSET_ID_RE.test(assetId) && ASSET_VER_RE.test(version) ? { assetId, version } : null;
}
export const assetValue = (a: AssetRef) => `${a.assetId}|${a.version}`;

const oneLine = (v: unknown) => (typeof v === "string" ? v.normalize("NFKC").replace(/\s+/g, " ").trim() : "");
const storeUrl = (v: unknown) => {
  const u = typeof v === "string" ? v.trim() : "";
  return STORE_URL_RE.test(u) && u.length <= SB_LIMITS.urlMax ? u : null;
};
const STORE_URL_MSG = "https://www.amazon.co.jp/stores/ で始まるものを入れてください";

/** ASIN の欄（空白・改行・コンマ区切り）を読む。重なりは1つに */
export function parseAsinList(v: unknown): { ok: true; asins: string[] } | { ok: false; message: string } {
  const asins = [...new Set((typeof v === "string" ? v : "").normalize("NFKC").toUpperCase().split(/[\s,]+/).filter(Boolean))];
  const bad = asins.find((a) => !ASIN_RE.test(a));
  return bad ? { ok: false, message: `ASIN の形がちがいます：${bad}` } : { ok: true, asins };
}

/** SB の下書きの入力を確かめる。形ごとに要るものがちがう */
export function parseSbForm(f: {
  format: unknown;
  name: unknown;
  listingId: unknown;
  dailyBudget: unknown;
  defaultBid: unknown;
  keywords: unknown;
  brandEntityId: unknown;
  brandName: unknown;
  video: unknown;
  logo: unknown;
  headline: unknown;
  landingUrl: unknown;
  landingType?: unknown;
  asins?: unknown;
  cards?: { asin: unknown; headline: unknown; url: unknown }[];
}): { ok: true; value: SbDraftInput } | { ok: false; message: string } {
  const format = typeof f.format === "string" && f.format in SB_FORMAT_LABEL ? (f.format as SbFormat) : null;
  if (!format) return { ok: false, message: "SB の形を選んでください。" };
  const base = parseDraftForm({ targeting: "manual", name: f.name, listingId: f.listingId, dailyBudget: f.dailyBudget, defaultBid: f.defaultBid, keywords: f.keywords });
  if (!base.ok) return base.message.startsWith("マニュアル") ? { ok: false, message: "SB にはキーワードを1つ以上入れてください。" } : base;
  const brandEntityId = typeof f.brandEntityId === "string" ? f.brandEntityId.trim() : "";
  const brandName = typeof f.brandName === "string" ? f.brandName.normalize("NFKC").trim() : "";
  if (!ENTITY_RE.test(brandEntityId) || !brandName || brandName.length > SB_LIMITS.brandMax)
    return { ok: false, message: "ブランドを選んでください（「素材とブランドを読み込む」を押すと出ます）。" };
  let video: AssetRef | null = null;
  let logo: AssetRef | null = null;
  let headline: string | null = null;
  let landingUrl: string | null = null;
  let landingType: SbLandingType | null = null;
  let asins: string[] = [];
  const cards: SbCard[] = [];
  const needHeadline = () => {
    headline = oneLine(f.headline);
    return !headline || headline.length > SB_LIMITS.headlineMax ? `見出しは1〜${SB_LIMITS.headlineMax}文字にしてください。` : null;
  };
  if (format === "video" || format === "brand_video") {
    video = parseAssetValue(f.video);
    if (!video) return { ok: false, message: "動画を選んでください。" };
  }
  if (format === "brand_video" || format === "spotlight") {
    logo = parseAssetValue(f.logo);
    if (!logo) return { ok: false, message: `${format === "spotlight" ? "ストアスポットライト" : "ブランド動画"}にはロゴを選んでください。` };
    const h = needHeadline();
    if (h) return { ok: false, message: h };
    landingUrl = storeUrl(f.landingUrl);
    if (!landingUrl) return { ok: false, message: `ストアの URL は ${STORE_URL_MSG}。` };
  }
  if (format === "collection_manual" || format === "collection_auto") {
    // コレクションのロゴはなくてよい（選べば付ける）
    logo = f.logo ? parseAssetValue(f.logo) : null;
    if (f.logo && !logo) return { ok: false, message: "ロゴの選び方がちがいます。" };
  }
  if (format === "collection_manual") {
    const a = parseAsinList(f.asins);
    if (!a.ok) return a;
    if (a.asins.length < SB_LIMITS.collectionMin || a.asins.length > SB_LIMITS.collectionMax)
      return { ok: false, message: `コレクションの ASIN は${SB_LIMITS.collectionMin}〜${SB_LIMITS.collectionMax}件にしてください。` };
    asins = a.asins;
    landingType = f.landingType === "STORE" ? "STORE" : f.landingType === "ASIN_LIST" ? "ASIN_LIST" : null;
    if (!landingType) return { ok: false, message: "見た人の行き先（Amazon が作るページかストア）を選んでください。" };
    if (landingType === "STORE") {
      landingUrl = storeUrl(f.landingUrl);
      if (!landingUrl) return { ok: false, message: `ストアの URL は ${STORE_URL_MSG}。` };
    }
  }
  if (format === "spotlight") {
    const rows = f.cards ?? [];
    if (rows.length !== SB_LIMITS.cards) return { ok: false, message: "ストアのページ（カード）を3つ入れてください。" };
    for (const [i, r] of rows.entries()) {
      const asin = typeof r.asin === "string" ? r.asin.normalize("NFKC").trim().toUpperCase() : "";
      if (!ASIN_RE.test(asin)) return { ok: false, message: `カード${i + 1}：ASIN の形がちがいます。` };
      const h = oneLine(r.headline);
      if (!h || h.length > SB_LIMITS.headlineMax) return { ok: false, message: `カード${i + 1}：見出しは1〜${SB_LIMITS.headlineMax}文字にしてください。` };
      const url = storeUrl(r.url);
      if (!url) return { ok: false, message: `カード${i + 1}：ストアのページの URL は ${STORE_URL_MSG}。` };
      cards.push({ asin, headline: h, url });
    }
    if (new Set(cards.map((c) => c.url)).size < SB_LIMITS.cards) return { ok: false, message: "3つのカードは、それぞれちがうストアのページにしてください。" };
  }
  const { name, listingId, dailyBudget, defaultBid, keywords } = base.value;
  return { ok: true, value: { format, name, listingId, dailyBudget, defaultBid, keywords, brandEntityId, brandName, video, logo, headline, landingUrl, landingType, asins, cards } };
}

const SB = "SPONSORED_BRANDS";

/** SB のキャンペーン：ブランドを指定、クリック課金、毎日の予算、開始は今 */
export function sbCampaignBody(d: { name: string; dailyBudget: number; brandEntityId: string }, now: Date) {
  return {
    campaigns: [
      {
        adProduct: SB,
        name: d.name,
        state: "ENABLED",
        costType: "CPC",
        marketplaceScope: "SINGLE_MARKETPLACE",
        startDateTime: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
        brandId: d.brandEntityId,
        budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: d.dailyBudget } } } }],
      },
    ],
  };
}

export function sbAdGroupBody(campaignId: string, name: string) {
  return { adGroups: [{ adProduct: SB, campaignId, name: name.slice(0, 120), state: "ENABLED" }] };
}

type SbAdInput = Pick<SbDraftInput, "name" | "format" | "brandName" | "video" | "logo" | "headline" | "landingUrl" | "landingType" | "asins" | "cards">;
const asinProduct = (asin: string) => ({ productId: asin, productIdType: "ASIN" });
const image = (a: AssetRef) => ({ assetId: a.assetId, assetVersion: a.version });

/** 広告の中身（形ごと）。main_asin は広告する機種の ASIN（動画で使う） */
export function sbCreative(d: SbAdInput, mainAsin: string): Record<string, unknown> {
  switch (d.format) {
    case "video":
    case "brand_video": {
      const common = { videos: d.video ? [image(d.video)] : [], products: [asinProduct(mainAsin)] };
      return {
        productVideoSettings:
          d.format === "brand_video" && d.logo && d.headline && d.landingUrl
            ? { ...common, brand: d.brandName, brandLogos: [image(d.logo)], headlines: [d.headline], landingPage: { landingPageType: "STORE", landingPageUrl: d.landingUrl } }
            : { ...common, landingPage: { landingPageType: "DETAIL_PAGE" } },
      };
    }
    case "collection_manual":
      return {
        manualCollectionSettings: {
          sharedSettings: { brand: d.brandName, ...(d.logo ? { brandLogos: image(d.logo) } : {}) },
          productInclusions: d.asins.map(asinProduct),
          landingPage: d.landingType === "STORE" && d.landingUrl ? { landingPageType: "STORE", landingPageUrl: d.landingUrl } : { landingPageType: "ASIN_LIST" },
        },
      };
    case "collection_auto":
      return { autoCollectionSettings: { sharedSettings: { brand: d.brandName, ...(d.logo ? { brandLogos: image(d.logo) } : {}) } } };
    case "spotlight":
      return {
        storeSpotlightSettings: {
          brand: d.brandName,
          brandLogos: d.logo ? [image(d.logo)] : [],
          headlines: d.headline ? [d.headline] : [],
          landingPage: { landingPageType: "STORE", landingPageUrl: d.landingUrl ?? "" },
          cards: d.cards.map((c) => ({ headline: c.headline, products: asinProduct(c.asin), landingPage: { landingPageType: "STORE", landingPageUrl: c.url } })),
        },
      };
  }
}

export function sbAdBody(adGroupId: string, d: SbAdInput, mainAsin: string) {
  return {
    ads: [{ adGroupId, adProduct: SB, adType: "COMPONENT", name: d.name.slice(0, 120), state: "ENABLED", creative: { componentCreative: sbCreative(d, mainAsin) } }],
  };
}

export function sbKeywordsBody(adGroupId: string, keywords: DraftKeyword[], defaultBid: number) {
  const b = createKeywordsBody(adGroupId, keywords, defaultBid);
  return { targets: b.targets.map((t) => ({ ...t, adProduct: SB })) };
}

// ---------- ブランドと素材（読むだけ） ----------

export type BrandOption = { entityId: string; name: string };
export type AssetOption = AssetRef & { name: string; durationSec: number | null; width: number | null; height: number | null; url: string | null };

/** GET /brands の返事：[{brandId, brandEntityId, brandRegistryName}]。SB のキャンペーンには brandEntityId を使う */
export function parseBrands(body: unknown): BrandOption[] {
  const out: BrandOption[] = [];
  for (const x of Array.isArray(body) ? body : []) {
    const o = (x ?? {}) as { brandEntityId?: unknown; brandId?: unknown; brandRegistryName?: unknown };
    const entityId = typeof o.brandEntityId === "string" ? o.brandEntityId : typeof o.brandId === "string" ? o.brandId : "";
    const name = typeof o.brandRegistryName === "string" ? o.brandRegistryName.normalize("NFKC").trim().slice(0, SB_LIMITS.brandMax) : "";
    if (ENTITY_RE.test(entityId) && name && !out.some((b) => b.entityId === entityId)) out.push({ entityId, name });
  }
  return out;
}

/** 素材を探す中身：動画か、画像のロゴ。新しい順に100件 */
export function assetSearchBody(kind: "video" | "logo") {
  const valueFilters =
    kind === "video"
      ? [{ valueField: "ASSET_TYPE", values: ["VIDEO"] }]
      : [
          { valueField: "ASSET_TYPE", values: ["IMAGE"] },
          { valueField: "ASSET_SUB_TYPE", values: ["LOGO"] },
        ];
  return { filterCriteria: { valueFilters }, sortCriteria: { field: "CREATED_TIME", order: "DESC" }, pageCriteria: { size: 100 } };
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);

/** 素材の一覧の返事を読む。使えるもの（ACTIVE。状態がなければ使えるとみなす）だけ */
export function parseAssets(body: unknown): AssetOption[] {
  const list = (body as { assetList?: unknown } | null)?.assetList;
  const out: AssetOption[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const o = (x ?? {}) as Record<string, unknown>;
    const assetId = typeof o.assetId === "string" ? o.assetId : "";
    const version = typeof o.version === "string" ? o.version : typeof o.version === "number" ? String(o.version) : "";
    if (!ASSET_ID_RE.test(assetId) || !ASSET_VER_RE.test(version)) continue;
    if (typeof o.status === "string" && o.status !== "ACTIVE") continue;
    const meta = (o.fileMetadata ?? {}) as Record<string, unknown>;
    const urls = (o.storageLocationUrls ?? {}) as Record<string, unknown>;
    const url = typeof urls.defaultUrl === "string" && /^https:\/\//.test(urls.defaultUrl) ? urls.defaultUrl : null;
    const d = num(meta.duration);
    out.push({
      assetId,
      version,
      name: (typeof o.name === "string" && o.name.trim() ? o.name.trim() : assetId).slice(0, 120),
      // 長さは秒（ミリ秒らしい大きな値なら秒に直す）
      durationSec: d === null ? null : d > 1000 ? Math.round(d / 1000) : Math.round(d),
      width: num(meta.resolutionWidth) ?? num(meta.width),
      height: num(meta.resolutionHeight) ?? num(meta.height),
      url,
    });
  }
  return out;
}
