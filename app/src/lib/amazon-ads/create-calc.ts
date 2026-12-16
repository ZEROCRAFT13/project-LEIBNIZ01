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

export type SdDraftInput = { name: string; listingId: number; dailyBudget: number; defaultBid: number; tactic: SdTactic; targets: SdTarget[] };

/** SD の下書きの入力を確かめる。狙い方ごとに選べるターゲットだけ */
export function parseSdForm(f: { tactic: unknown; name: unknown; listingId: unknown; dailyBudget: unknown; defaultBid: unknown; kinds: unknown[]; asins: unknown; lookback: unknown }):
  | { ok: true; value: SdDraftInput }
  | { ok: false; message: string } {
  const tactic = f.tactic === "T00020" || f.tactic === "T00030" ? f.tactic : null;
  if (!tactic) return { ok: false, message: "SD の狙い方（商品ターゲティングかオーディエンス）を選んでください。" };
  const base = parseDraftForm({ targeting: "manual", name: f.name, listingId: f.listingId, dailyBudget: f.dailyBudget, defaultBid: f.defaultBid, keywords: "x" });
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
  const { name, listingId, dailyBudget, defaultBid } = base.value;
  return { ok: true, value: { name, listingId, dailyBudget, defaultBid, tactic, targets } };
}

/** SD のキャンペーン：開始日は今日（日本時間、YYYYMMDD）、毎日の予算、クリック課金 */
export function sdCampaignBody(d: { name: string; tactic: SdTactic; dailyBudget: number }, todayYmd: string) {
  return [{ name: d.name, tactic: d.tactic, startDate: todayYmd.replace(/-/g, ""), state: "enabled", budget: d.dailyBudget, budgetType: "daily", costType: "cpc" }];
}
export function sdAdGroupBody(campaignId: string, name: string, defaultBid: number) {
  return [{ campaignId: Number(campaignId), name: name.slice(0, 120), defaultBid, bidOptimization: "clicks", state: "enabled" }];
}
export function sdProductAdBody(campaignId: string, adGroupId: string, sellerSku: string) {
  return [{ campaignId: Number(campaignId), adGroupId: Number(adGroupId), sku: sellerSku, state: "enabled" }];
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
