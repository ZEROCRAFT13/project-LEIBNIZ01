// 新しい広告キャンペーンの作成の決め方（仕様書 F14）。DB・通信を使わないので、そのままテストできる。
//   ・入力（画面の下書き）を確かめる：名前・予算（100円以上）・入札（2円以上）・キーワード（マニュアルだけ、200件まで）
//   ・Ads API v1 に送る中身（キャンペーン・広告グループ・広告・キーワード）と、返事から作れた ID を取り出す
//   ・形は Amazon が公開している Ads API v1 の仕様（OpenAPI）に合わせた

export type MatchType = "EXACT" | "PHRASE" | "BROAD";
export const MATCH_LABEL: Record<MatchType, string> = { EXACT: "完全一致", PHRASE: "フレーズ一致", BROAD: "部分一致" };
export type DraftKeyword = { keyword: string; matchType: MatchType; bid: number | null };

export const LIMITS = { nameMax: 128, budgetMin: 100, budgetMax: 1_000_000, bidMin: 2, bidMax: 10_000, keywordsMax: 200, keywordMax: 80, listingsMax: 300, adsPerCall: 50, recAsinsMax: 20 } as const;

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

/** SP の狙い方：オート・マニュアル（キーワード）・商品ターゲティング（ASIN・カテゴリ） */
export type SpTargeting = "auto" | "manual" | "product";

/** listingIds：広告する出品（SKU）。1つのキャンペーンに複数入れられる（バリエーションの子など）。listingId は最初のもの。spTargets は商品ターゲティングだけ */
/** 追加の広告グループ（SP マニュアル。GPU ごとのスペック指名など。追加設計書 6章） */
export type ExtraGroup = { key: string; name: string; listingIds: number[]; keywords: DraftKeyword[] };
export type DraftInput = { targeting: SpTargeting; name: string; listingId: number; listingIds: number[]; dailyBudget: number; defaultBid: number; keywords: DraftKeyword[]; spTargets?: SpTarget[]; extraGroups?: ExtraGroup[]; endsAt?: Date | null };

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
  targets?: unknown;
}):
  | { ok: true; value: DraftInput }
  | { ok: false; message: string } {
  const targeting = f.targeting === "auto" || f.targeting === "manual" || f.targeting === "product" ? f.targeting : null;
  if (!targeting) return { ok: false, message: "オート・マニュアル・商品ターゲティングのどれかを選んでください。" };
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
  if (targeting === "product") {
    const t = parseSpTargetLines(typeof f.targets === "string" ? f.targets : "");
    if (!t.ok) return t;
    if (t.targets.length === 0) return { ok: false, message: "商品ターゲティングには、狙う ASIN かカテゴリを1つ以上入れてください。" };
    return { ok: true, value: { targeting, name, listingId, listingIds, dailyBudget, defaultBid, keywords, spTargets: t.targets } };
  }
  return { ok: true, value: { targeting, name, listingId, listingIds, dailyBudget, defaultBid, keywords } };
}

/**
 * セール専用のキャンペーンの終わる日時（画面の「YYYY-MM-DDTHH:mm」は日本時間）。空なら終わりなし。
 * 1時間より先・92日以内（Amazon の日付は分まで）
 */
export function parseEndsAt(v: unknown, now: Date): { ok: true; endsAt: Date | null } | { ok: false; message: string } {
  const s = typeof v === "string" ? v.trim() : "";
  if (s === "") return { ok: true, endsAt: null };
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(s);
  if (!m) return { ok: false, message: "終わる日時の形が読めません。" };
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:00+09:00`);
  if (!Number.isFinite(t)) return { ok: false, message: "終わる日時の形が読めません。" };
  if (t < now.getTime() + 3_600_000) return { ok: false, message: "終わる日時は、いまから1時間より先にしてください。" };
  if (t > now.getTime() + 92 * 86_400_000) return { ok: false, message: "終わる日時は92日以内にしてください。" };
  return { ok: true, endsAt: new Date(t) };
}

/** マニュアルの下書きに足す広告グループ（手で作るとき。追加設計書 6章）。9つまで（主力と合わせて10）。出品はキャンペーンの出品の中から */
export const EXTRA_GROUPS_MAX = 9;
export function parseExtraGroupsForm(
  groups: { name: unknown; keywords: unknown; listingIds: unknown[] }[],
  campaignListingIds: number[],
): { ok: true; groups: ExtraGroup[] } | { ok: false; message: string } {
  const out: ExtraGroup[] = [];
  const used = groups.filter((g) => (typeof g.name === "string" && g.name.trim() !== "") || (typeof g.keywords === "string" && g.keywords.trim() !== ""));
  if (used.length > EXTRA_GROUPS_MAX) return { ok: false, message: `足す広告グループは${EXTRA_GROUPS_MAX}つまでです。` };
  for (const [i, g] of used.entries()) {
    const n = i + 1;
    const name = typeof g.name === "string" ? g.name.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
    if (!name || name.length > LIMITS.nameMax) return { ok: false, message: `足す広告グループ${n}の名前を1〜${LIMITS.nameMax}文字で入れてください。` };
    if (out.some((o) => o.name === name)) return { ok: false, message: `広告グループの名前「${name}」が重なっています。` };
    const ids = parseListingIds(g.listingIds);
    if (!ids || ids.some((id) => !campaignListingIds.includes(id))) return { ok: false, message: `足す広告グループ「${name}」の出品を、キャンペーンで選んだ出品の中から1つ以上選んでください。` };
    const k = parseKeywordLines(typeof g.keywords === "string" ? g.keywords : "");
    if (!k.ok) return { ok: false, message: `「${name}」：${k.message}` };
    if (k.keywords.length === 0) return { ok: false, message: `足す広告グループ「${name}」にキーワードを1つ以上入れてください。` };
    out.push({ key: `g${n}`, name, listingIds: ids, keywords: k.keywords });
  }
  return { ok: true, groups: out };
}

/** 名前の決まった形（初期値）：機種 SPオート 2026-12 */
export function defaultCampaignName(skuCode: string, targeting: SpTargeting, today: string): string {
  return `${skuCode} SP${SP_TARGETING_NAME[targeting]} ${today.slice(0, 7)}`;
}

/** キャンペーン名に入れる呼び名 */
export const SP_TARGETING_NAME: Record<SpTargeting, string> = { auto: "オート", manual: "マニュアル", product: "商品" };

// ---------- Ads API v1 に送る中身 ----------

const SP = "SPONSORED_PRODUCTS";

/** キャンペーン：オートは Amazon にターゲットを作らせる（autoCreateTargets）。開始は今 */
export function createCampaignBody(d: { name: string; targeting: SpTargeting; dailyBudget: number; endsAt?: Date | null }, now: Date) {
  return {
    campaigns: [
      {
        adProduct: SP,
        name: d.name,
        state: "ENABLED",
        marketplaceScope: "SINGLE_MARKETPLACE",
        // 配信する国（Amazon.co.jp）。Amazon は countries か marketplaceId のどちらかを求める
        countries: ["JP"],
        startDateTime: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
        // セール専用のキャンペーン（追加設計書 7章）：終わる日時を過ぎたら Amazon が配信を止める
        ...(d.endsAt ? { endDateTime: d.endsAt.toISOString().replace(/\.\d{3}Z$/, "Z") } : {}),
        autoCreationSettings: { autoCreateTargets: d.targeting === "auto" },
        budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: d.dailyBudget } } } }],
      },
    ],
  };
}

export function createAdGroupBody(campaignId: string, name: string, defaultBid: number) {
  return { adGroups: [{ adProduct: SP, campaignId, name: name.slice(0, 120), state: "ENABLED", bid: { defaultBid } }] };
}

/** 広告を1回に送る数（LIMITS.adsPerCall）ずつに分ける。多すぎて、まとめて断られないように */
export function adChunks<T>(list: T[]): T[][] {
  return Array.from({ length: Math.ceil(list.length / LIMITS.adsPerCall) }, (_, i) => list.slice(i * LIMITS.adsPerCall, (i + 1) * LIMITS.adsPerCall));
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

// ---------- SP の商品ターゲティング（ASIN・カテゴリを狙うマニュアル。Ads API v1） ----------
//   ・ASIN：その商品だけ（PRODUCT_EXACT）か、似た商品まで広げる（PRODUCT_SIMILAR）
//   ・カテゴリ：Amazon のカテゴリ ID（おすすめのカテゴリから選ぶ）
//   ・source：どこから来た狙う先か（amazon＝Amazon のおすすめ、own＝自社のほかの機種、competitor＝競合、manual＝手で入れた）

export type SpProductMatch = "PRODUCT_EXACT" | "PRODUCT_SIMILAR";
export const SP_MATCH_LABEL: Record<SpProductMatch, string> = { PRODUCT_EXACT: "その商品だけ", PRODUCT_SIMILAR: "似た商品にも広げる" };
export type SpTargetSource = "amazon" | "own" | "competitor" | "manual";
export const SP_SOURCE_LABEL: Record<SpTargetSource, string> = { amazon: "おすすめ", own: "自社", competitor: "競合", manual: "手入力" };
export type SpTarget =
  | { type: "asin"; id: string; matchType: SpProductMatch; label: string; source: SpTargetSource; bid: number | null }
  | { type: "category"; id: string; label: string; source: SpTargetSource; bid: number | null; refine?: CategoryRefine };
/** カテゴリの絞り込み：価格帯（円）と、星の評価の下限（1〜4） */
export type CategoryRefine = { priceMin?: number; priceMax?: number; ratingMin?: number };
export const SP_TARGET_LIMITS = { max: 200, labelMax: 100 } as const;

const SP_ASIN_RE = /^B0[0-9A-Z]{8}$/;
const SOURCE_WORDS: Record<string, SpTargetSource> = { おすすめ: "amazon", 自社: "own", 競合: "competitor", 手入力: "manual" };
const SIMILAR_WORDS = new Set(["広げる", "拡張", "似た商品", "similar", "expanded"]);
const EXACT_WORDS = new Set(["その商品だけ", "完全", "exact"]);

/** 同じ狙う先かを見分ける鍵（やり直しで二重に作らないため） */
export const spTargetKey = (t: SpTarget) => (t.type === "asin" ? `asin:${t.matchType}:${t.id}` : `category:${t.id}${t.refine ? `:${t.refine.priceMin ?? ""}-${t.refine.priceMax ?? ""}:${t.refine.ratingMin ?? ""}` : ""}`);

/** 絞り込みの書き方（欄の1行と画面の表示で同じ）。例「価格100000-250000」「評価4以上」 */
export function refineParts(r: CategoryRefine | undefined): string[] {
  if (!r) return [];
  return [
    ...(r.priceMin !== undefined || r.priceMax !== undefined ? [`価格${r.priceMin ?? ""}-${r.priceMax ?? ""}`] : []),
    ...(r.ratingMin !== undefined ? [`評価${r.ratingMin}以上`] : []),
  ];
}

/** 絞り込みの1つ（「価格…」「評価…」）を読む。絞り込みの書き方でなければ null、値がおかしければ "bad" */
function parseRefine(p: string): CategoryRefine | "bad" | null {
  const price = /^価格\s*(\d*)円?\s*[-~〜]\s*(\d*)円?$/.exec(p);
  if (price) {
    const min = price[1] === "" ? undefined : Number(price[1]);
    const max = price[2] === "" ? undefined : Number(price[2]);
    if ((min === undefined && max === undefined) || (min ?? 0) > 10_000_000 || (max ?? 0) > 10_000_000 || (min !== undefined && max !== undefined && min >= max) || max === 0) return "bad";
    return { ...(min !== undefined ? { priceMin: min } : {}), ...(max !== undefined ? { priceMax: max } : {}) };
  }
  const rating = /^評価\s*([0-9.]+)\s*以上$/.exec(p);
  if (rating) return /^[1-4]$/.test(rating[1]) ? { ratingMin: Number(rating[1]) } : "bad";
  return null;
}

/** 狙う先の1行の書き方（画面がおすすめから入れるときにも使う） */
export function spTargetLine(t: SpTarget): string {
  const head = t.type === "asin" ? t.id : `カテゴリ:${t.id}`;
  const parts = [head];
  if (t.type === "asin" && t.matchType === "PRODUCT_SIMILAR") parts.push("広げる");
  if (t.type === "category") parts.push(...refineParts(t.refine));
  if (t.bid !== null) parts.push(String(t.bid));
  const label = `[${SP_SOURCE_LABEL[t.source]}] ${t.label}`.trim();
  parts.push(label.replace(/[,，\t]/g, " "));
  return parts.join(", ");
}

/**
 * 狙う先の欄を読む。1行に1つ：
 *   「B0XXXXXXXX, 広げる（なくてよい）, 入札（なくてよい）, [おすすめ] メモ（なくてよい）」
 *   「カテゴリ:123456789, 価格100000-250000（なくてよい）, 評価4以上（なくてよい）, 入札（なくてよい）, [おすすめ] カテゴリ名（なくてよい）」
 * 「広げる」を書くと似た商品まで、書かなければその商品だけ。メモの頭の [おすすめ]・[自社]・[競合] はどこから来たか
 */
export function parseSpTargetLines(text: string): { ok: true; targets: SpTarget[] } | { ok: false; message: string } {
  const out: SpTarget[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const [i, line] of lines.entries()) {
    const parts = line.split(/[,，\t]/).map((p) => p.normalize("NFKC").trim());
    const head = parts[0].replace(/\s+/g, "");
    const cat = /^(?:カテゴリ|category):(\d{1,20})$/i.exec(head);
    const asin = head.toUpperCase();
    if (!cat && !SP_ASIN_RE.test(asin)) return { ok: false, message: `${i + 1}行目：ASIN（B0…の10文字）か「カテゴリ:番号」で書いてください。` };
    let matchType: SpProductMatch = "PRODUCT_EXACT";
    let bid: number | null = null;
    let label = "";
    let refine: CategoryRefine | undefined;
    for (const p of parts.slice(1)) {
      if (!p) continue;
      const rf = parseRefine(p);
      if (rf === "bad") return { ok: false, message: `${i + 1}行目：絞り込みは「価格100000-250000」（片方だけでもよい）か「評価4以上」（1〜4）の形にしてください。` };
      if (rf) {
        if (!cat) return { ok: false, message: `${i + 1}行目：価格・評価の絞り込みは、カテゴリにだけ付けられます。` };
        refine = { ...refine, ...rf };
        continue;
      }
      const low = p.toLowerCase();
      if (/^\d+$/.test(p.replace(/[円\s]/g, ""))) {
        bid = intIn(p, LIMITS.bidMin, LIMITS.bidMax);
        if (bid === null) return { ok: false, message: `${i + 1}行目：入札は ${LIMITS.bidMin}〜${LIMITS.bidMax.toLocaleString("ja-JP")}円の整数にしてください。` };
      } else if (SIMILAR_WORDS.has(low)) {
        if (cat) return { ok: false, message: `${i + 1}行目：「広げる」は ASIN にだけ付けられます。` };
        matchType = "PRODUCT_SIMILAR";
      } else if (EXACT_WORDS.has(low)) matchType = "PRODUCT_EXACT";
      else if (!label) label = p;
      else return { ok: false, message: `${i + 1}行目：書き方がちがいます（コンマで区切るのは「広げる」・入札・メモだけ）。` };
    }
    let source: SpTargetSource = "manual";
    const m = /^\[([^\]]{1,6})\]\s*/.exec(label);
    if (m && SOURCE_WORDS[m[1]]) {
      source = SOURCE_WORDS[m[1]];
      label = label.slice(m[0].length);
    }
    label = label.replace(/\s+/g, " ").trim().slice(0, SP_TARGET_LIMITS.labelMax);
    const t: SpTarget = cat ? { type: "category", id: cat[1], label, source, bid, ...(refine ? { refine } : {}) } : { type: "asin", id: asin, matchType, label, source, bid };
    if (out.some((x) => spTargetKey(x) === spTargetKey(t))) return { ok: false, message: `${i + 1}行目：同じ狙う先が重なっています。` };
    out.push(t);
  }
  if (out.length > SP_TARGET_LIMITS.max) return { ok: false, message: `狙う先は${SP_TARGET_LIMITS.max}件までです。` };
  return { ok: true, targets: out };
}

/**
 * 広告する商品が1つだけのとき、その商品そのものは狙えない（自分のページに自分の広告）。重なった ASIN。
 * 2つ以上なら、ほかの商品の広告が出るので狙ってよい（自社商品への広告）
 */
export function selfTargets(targets: SpTarget[], advertisedAsins: string[]): string[] {
  const own = new Set(advertisedAsins.map((a) => a.toUpperCase()));
  if (own.size !== 1) return [];
  return targets.filter((t) => t.type === "asin" && own.has(t.id)).map((t) => t.id);
}

const refineBody = (r: CategoryRefine | undefined) => ({
  ...(r?.priceMin !== undefined ? { productPriceGreaterThan: r.priceMin } : {}),
  ...(r?.priceMax !== undefined ? { productPriceLessThan: r.priceMax } : {}),
  ...(r?.ratingMin !== undefined ? { productRatingGreaterThan: r.ratingMin } : {}),
});

export function createProductTargetsBody(adGroupId: string, targets: SpTarget[], defaultBid: number) {
  return {
    targets: targets.map((t) => ({
      adGroupId,
      adProduct: SP,
      negative: false,
      state: "ENABLED",
      targetType: t.type === "asin" ? "PRODUCT" : "PRODUCT_CATEGORY",
      bid: { bid: t.bid ?? defaultBid },
      targetDetails:
        t.type === "asin"
          ? { productTarget: { matchType: t.matchType, product: { productId: t.id }, productIdType: "ASIN" } }
          : { productCategoryTarget: { productCategoryRefinement: { productCategoryRefinement: { productCategoryId: t.id, ...refineBody(t.refine) } } } },
    })),
  };
}

/** おすすめの商品（ASIN）を頼む中身（従来の SP の API v3）。広告する商品の ASIN（最初の20件まで） */
export function productRecRequest(asins: string[]) {
  return { adAsins: [...new Set(asins)].slice(0, LIMITS.recAsinsMax), count: 50, locale: "ja_JP" };
}

export type ProductRec = { asin: string; theme: string };
export function parseProductRecs(body: unknown): ProductRec[] {
  const list = (body as { recommendations?: unknown } | null)?.recommendations;
  const out: ProductRec[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const o = (x ?? {}) as { recommendedAsin?: unknown; themes?: unknown };
    const asin = typeof o.recommendedAsin === "string" ? o.recommendedAsin.toUpperCase() : "";
    if (!SP_ASIN_RE.test(asin) || out.some((r) => r.asin === asin)) continue;
    const theme = Array.isArray(o.themes) && typeof o.themes[0] === "string" ? o.themes[0].slice(0, 80) : "";
    out.push({ asin, theme });
    if (out.length >= 50) break;
  }
  return out;
}

/** おすすめのカテゴリを頼む中身（従来の SP の API v3） */
export function categoryRecRequest(asins: string[]) {
  return { asins: [...new Set(asins)].slice(0, LIMITS.recAsinsMax), includeAncestor: false };
}

export type CategoryRec = { id: string; name: string; path: string };
/** 返事を読む。狙えないカテゴリは落とし、深い（細かい）ものから並べる */
export function parseCategoryRecs(body: unknown): CategoryRec[] {
  const list = (body as { categories?: unknown } | null)?.categories;
  const out: CategoryRec[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const o = (x ?? {}) as { id?: unknown; name?: unknown; path?: unknown; canBeTargeted?: unknown };
    const id = typeof o.id === "string" || typeof o.id === "number" ? String(o.id) : "";
    if (!/^\d{1,20}$/.test(id) || o.canBeTargeted === false || out.some((c) => c.id === id)) continue;
    out.push({ id, name: typeof o.name === "string" ? o.name.slice(0, 100) : id, path: typeof o.path === "string" ? o.path.slice(0, 300) : "" });
  }
  const depth = (c: CategoryRec) => c.path.split("/").filter(Boolean).length;
  return out.sort((a, b) => depth(b) - depth(a)).slice(0, 30);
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
        // 配信する国（Amazon.co.jp）。Amazon は countries か marketplaceId のどちらかを求める
        countries: ["JP"],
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
