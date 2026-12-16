// 新しい広告キャンペーンの作成の決め方（仕様書 F14）。DB・通信を使わないので、そのままテストできる。
//   ・入力（画面の下書き）を確かめる：名前・予算（100円以上）・入札（2円以上）・キーワード（マニュアルだけ、200件まで）
//   ・Ads API v1 に送る中身（キャンペーン・広告グループ・広告・キーワード）と、返事から作れた ID を取り出す
//   ・形は Amazon が公開している Ads API v1 の仕様（OpenAPI）に合わせた

export type MatchType = "EXACT" | "PHRASE" | "BROAD";
export const MATCH_LABEL: Record<MatchType, string> = { EXACT: "完全一致", PHRASE: "フレーズ一致", BROAD: "部分一致" };
export type DraftKeyword = { keyword: string; matchType: MatchType; bid: number | null };

export const LIMITS = { nameMax: 128, budgetMin: 100, budgetMax: 1_000_000, bidMin: 2, bidMax: 10_000, keywordsMax: 200, keywordMax: 80 } as const;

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

export type DraftInput = { targeting: "auto" | "manual"; name: string; listingId: number; dailyBudget: number; defaultBid: number; keywords: DraftKeyword[] };

/** 画面から来た値を確かめる */
export function parseDraftForm(f: { targeting: unknown; name: unknown; listingId: unknown; dailyBudget: unknown; defaultBid: unknown; keywords: unknown }):
  | { ok: true; value: DraftInput }
  | { ok: false; message: string } {
  const targeting = f.targeting === "auto" || f.targeting === "manual" ? f.targeting : null;
  if (!targeting) return { ok: false, message: "オートかマニュアルを選んでください。" };
  const name = typeof f.name === "string" ? f.name.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
  if (!name || name.length > LIMITS.nameMax) return { ok: false, message: `キャンペーン名は1〜${LIMITS.nameMax}文字にしてください。` };
  const listingId = intIn(f.listingId, 1, Number.MAX_SAFE_INTEGER);
  if (!listingId) return { ok: false, message: "広告する機種（出品）を選んでください。" };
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
  return { ok: true, value: { targeting, name, listingId, dailyBudget, defaultBid, keywords } };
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

/** 広告：出品者は出品 SKU で広告する */
export function createAdBody(adGroupId: string, sellerSku: string) {
  return {
    ads: [
      {
        adGroupId,
        adProduct: SP,
        adType: "PRODUCT_AD",
        state: "ENABLED",
        creative: { productCreative: { productCreativeSettings: { advertisedProduct: { productId: sellerSku, productIdType: "SKU" } } } },
      },
    ],
  };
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

/** 機種の ASIN から、クリックの多い順に最大100件 */
export function keywordRecRequest(asin: string) {
  return { recommendationType: "KEYWORDS_FOR_ASINS", asins: [asin], maxRecommendations: 100, sortDimension: "CLICKS", locale: "ja_JP", bidsEnabled: true };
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
