// 新しい広告の設定を Claude に考えてもらうときの決め方（仕様書 F14）。DB・通信を使わないので、そのままテストできる。
//   ・Claude に渡すのは、出品（機種名・ASIN）・Amazon のおすすめキーワード・今までに売れた検索語句・目標の ACOS だけ（個人情報なし）
//   ・Claude が決めるのは言葉だけ：商品のまとまりの呼び名、キーワードと一致の種類、考えの説明
//   ・予算・入札はプログラムが計算する（ルール5）。Claude の答えの数字は使わない
import type { Prompt } from "@/lib/ai/jobs";
import { LIMITS, SP_TARGETING_NAME, type CategoryRec, type DraftKeyword, type KeywordRec, type MatchType, type SpTargeting } from "@/lib/amazon-ads/create-calc";
import type { CatalogItem } from "@/lib/amazon/catalog-calc";

export const PLAN_PROMPT: Prompt = {
  name: "ads_campaign_plan",
  version: 2,
  body: `あなたは、Amazon.co.jp で自作PCを組み立てて売る小さな会社の、広告担当の補佐です。
これから、選んだ出品（同じ商品のバリエーションなど）に、スポンサープロダクト広告のキャンペーンを作ります。作る種類は入力の kinds にあります（auto＝オート、manual＝キーワードを決めるマニュアル、product＝商品・カテゴリを狙う商品ターゲティング）。その設定の言葉の部分を考えてください。
入力は JSON です。products は広告する出品、amazonKeywords は Amazon のおすすめキーワード（クリックの多い順）、provenSearchTerms は今までの広告で注文につながった検索語句、targetAcosPct は目標の ACOS（%）です。
kinds に product があるときだけ、categoryCandidates（Amazon のおすすめのカテゴリ）、competitorCandidates（Amazon のカタログで見つかったほかの会社の商品。asin・title・brand）、ownModels（自社のほかの機種）も入ります。

すること：
1. label：キャンペーン名に使う、商品のまとまりの短い呼び名（20字以内。例：「RTX5070 白ケース」）。
2. keywords（kinds に manual があるときだけ。ないときは空の配列）：マニュアルのキャンペーンで狙うキーワードを 10〜30 個。amazonKeywords と provenSearchTerms から選ぶのを基本にし、足りなければ自分の案を 5 個まで足す（source を "idea" にする）。
   一致の種類（matchType）は、商品にぴったりの具体的な言葉は EXACT、よく使われる組み合わせは PHRASE、広く拾いたい一般的な言葉は BROAD。同じ言葉を複数の一致の種類で入れない。
   商品と関係のない言葉、ほかの会社のブランド名・商標、誤解を招く言葉は入れない。
3. kinds に product があるときだけ（ないときは空の配列）：
   - categories：狙うカテゴリを categoryCandidates の id から 3 個まで。広告する商品と同じ種類の、細かいカテゴリを選ぶ。
   - competitors：狙う競合の商品を competitorCandidates の asin から 15 個まで。広告する商品と用途・性能（CPU・グラボの格など）・種類が近く、お客様が比べそうな商品を選ぶ。関係のない商品・部品・中古は選ばない。
   - own：守りとして狙う自社の機種を ownModels の asin から 10 個まで。広告する商品と比べられやすい近い機種を選ぶ。
   どれも候補にない値を作らない。候補がなければ空の配列。
4. note：この設定にした考えを、代表向けに日本語で 250 字以内。

決まり：
- 金額・入札額・予算額・数字の目標を提案しない（数字はプログラムが決める）。
- 入力にない事実（売れ行き・在庫・価格など）を作らない。
- 答えは次の JSON だけ。前後に説明を書かない。
{"label":"…","keywords":[{"keyword":"…","matchType":"EXACT|PHRASE|BROAD","source":"amazon|proven|idea"}],"categories":["…"],"competitors":["B0…"],"own":["B0…"],"note":"…"}`,
};

export const PLAN_LIMITS = { productsMax: 50, labelMax: 20, keywordsMin: 1, keywordsMax: 30, ideasMax: 5, noteMax: 600, amazonInput: 60, provenInput: 20, categoriesMax: 3, competitorsMax: 15, ownMax: 10, categoryInput: 30, competitorInput: 40, ownInput: 50 } as const;

export type PlanInput = {
  products: { sku: string; name: string; asin: string; fulfillment: string }[];
  amazonKeywords: KeywordRec[];
  provenSearchTerms: { term: string; orders: number; clicks: number }[];
  targetAcosPct: number | null;
  /** 作る種類（なければオートとマニュアル） */
  kinds?: SpTargeting[];
  /** 商品ターゲティングの候補（product のときだけ） */
  categories?: CategoryRec[];
  competitors?: CatalogItem[];
  ownModels?: { asin: string; sku: string; name: string }[];
};

const kindsOf = (p: PlanInput): SpTargeting[] => p.kinds ?? ["auto", "manual"];

/** 多すぎるときは、先頭に偏らないように等間隔で max 件を選ぶ */
export const spread = <T,>(list: T[], max: number): T[] => (list.length <= max ? list : Array.from({ length: max }, (_, i) => list[Math.floor((i * list.length) / max)]));

/** Claude に渡す JSON（数が多いものは上から切る） */
export function planInputJson(p: PlanInput): string {
  return JSON.stringify({
    products: spread(p.products, PLAN_LIMITS.productsMax),
    amazonKeywords: p.amazonKeywords.slice(0, PLAN_LIMITS.amazonInput).map((k) => ({ keyword: k.keyword })),
    provenSearchTerms: p.provenSearchTerms.slice(0, PLAN_LIMITS.provenInput),
    targetAcosPct: p.targetAcosPct,
    kinds: kindsOf(p),
    ...(kindsOf(p).includes("product")
      ? {
          categoryCandidates: (p.categories ?? []).slice(0, PLAN_LIMITS.categoryInput).map((c) => ({ id: c.id, name: c.name, path: c.path })),
          competitorCandidates: (p.competitors ?? []).slice(0, PLAN_LIMITS.competitorInput),
          ownModels: (p.ownModels ?? []).slice(0, PLAN_LIMITS.ownInput),
        }
      : {}),
  });
}

export type PlanAnswer = {
  label: string;
  keywords: { keyword: string; matchType: MatchType; source: "amazon" | "proven" | "idea" }[];
  /** 商品ターゲティング：候補から選んだカテゴリの id・競合の ASIN・自社の ASIN（候補にないものは捨てる） */
  categories: string[];
  competitors: string[];
  own: string[];
  note: string;
};

/** 候補の中にある値だけを、重なりなく max 個まで */
const pickFrom = (v: unknown, allowed: Set<string>, max: number, upper: boolean): string[] => {
  const out: string[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    const t = typeof x === "string" || typeof x === "number" ? String(x).trim() : "";
    const k = upper ? t.toUpperCase() : t;
    if (allowed.has(k) && !out.includes(k)) out.push(k);
    if (out.length >= max) break;
  }
  return out;
};

const MATCH: MatchType[] = ["EXACT", "PHRASE", "BROAD"];

/** Claude の答えを確かめる。形のちがう行は捨てる。自分の案は5個まで。足りなければ null */
export function parsePlanAnswer(raw: unknown, input: PlanInput): PlanAnswer | null {
  const o = (raw ?? {}) as { label?: unknown; keywords?: unknown; categories?: unknown; competitors?: unknown; own?: unknown; note?: unknown };
  const kinds = kindsOf(input);
  const label = typeof o.label === "string" ? o.label.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, PLAN_LIMITS.labelMax) : "";
  if (!label) return null;
  const known = new Set([...input.amazonKeywords.map((k) => k.keyword.toLowerCase()), ...input.provenSearchTerms.map((t) => t.term.toLowerCase())]);
  const out: PlanAnswer["keywords"] = [];
  let ideas = 0;
  for (const x of kinds.includes("manual") && Array.isArray(o.keywords) ? o.keywords : []) {
    const k = (x ?? {}) as { keyword?: unknown; matchType?: unknown; source?: unknown };
    const keyword = typeof k.keyword === "string" ? k.keyword.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
    const matchType = typeof k.matchType === "string" ? (k.matchType.toUpperCase() as MatchType) : null;
    if (!keyword || keyword.length > LIMITS.keywordMax || !matchType || !MATCH.includes(matchType)) continue;
    if (out.some((e) => e.keyword.toLowerCase() === keyword.toLowerCase())) continue;
    const isKnown = known.has(keyword.toLowerCase());
    if (!isKnown) {
      if (ideas >= PLAN_LIMITS.ideasMax) continue;
      ideas += 1;
    }
    const source = isKnown ? (input.provenSearchTerms.some((t) => t.term.toLowerCase() === keyword.toLowerCase()) ? "proven" : "amazon") : "idea";
    out.push({ keyword, matchType, source });
    if (out.length >= PLAN_LIMITS.keywordsMax) break;
  }
  if (kinds.includes("manual") && out.length < PLAN_LIMITS.keywordsMin) return null;
  const product = kinds.includes("product");
  const categories = product ? pickFrom(o.categories, new Set((input.categories ?? []).map((c) => c.id)), PLAN_LIMITS.categoriesMax, false) : [];
  const competitors = product ? pickFrom(o.competitors, new Set((input.competitors ?? []).map((c) => c.asin)), PLAN_LIMITS.competitorsMax, true) : [];
  const own = product ? pickFrom(o.own, new Set((input.ownModels ?? []).map((c) => c.asin)), PLAN_LIMITS.ownMax, true) : [];
  const note = typeof o.note === "string" ? o.note.trim().slice(0, PLAN_LIMITS.noteMax) : "";
  return { label, keywords: out, categories, competitors, own, note };
}

// ---------- 数字（プログラムで計算する） ----------

/** 目標の ACOS で払える1クリックの上限：平均の注文額 × 注文率 × 目標の ACOS。データが少なければ null（上限なし） */
export function maxCpc(stats: { clicks: number; orders: number; sales: number }, targetAcosPct: number | null): number | null {
  if (targetAcosPct === null || !(targetAcosPct > 0) || stats.clicks < 50 || stats.orders < 3 || stats.sales <= 0) return null;
  const aov = stats.sales / stats.orders;
  const cvr = stats.orders / stats.clicks;
  return Math.max(LIMITS.bidMin, Math.floor((aov * cvr * targetAcosPct) / 100));
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length === 0 ? null : s.length % 2 ? s[(s.length - 1) / 2] : Math.round((s[s.length / 2 - 1] + s[s.length / 2]) / 2);
};
const clampBid = (n: number, cap: number | null) => Math.min(LIMITS.bidMax, Math.max(LIMITS.bidMin, cap === null ? n : Math.min(n, cap)));

export const PLAN_DEFAULT_BID = 50;

/**
 * 入札（どれもプログラムで計算する）：
 *   ・キーワードの入札＝Amazon のおすすめ入札（その一致の種類）。なければ基本の入札。どちらも1クリックの上限まで
 *   ・基本の入札（オートとマニュアルの初期値）＝選んだキーワードの完全一致のおすすめ入札の真ん中。なければ 50円
 */
export function planNumbers(keywords: PlanAnswer["keywords"], recs: KeywordRec[], cap: number | null): { defaultBid: number; keywords: DraftKeyword[] } {
  const rec = new Map(recs.map((r) => [r.keyword.toLowerCase(), r]));
  const exact = keywords.map((k) => rec.get(k.keyword.toLowerCase())?.bids.EXACT).filter((b): b is number => typeof b === "number");
  const defaultBid = clampBid(median(exact) ?? PLAN_DEFAULT_BID, cap);
  return {
    defaultBid,
    keywords: keywords.map((k) => {
      const b = rec.get(k.keyword.toLowerCase())?.bids[k.matchType];
      return { keyword: k.keyword, matchType: k.matchType, bid: typeof b === "number" ? clampBid(b, cap) : null };
    }),
  };
}

/**
 * 1日の予算を、選んだ種類に割合で分ける（100円単位に切り下げ、どれも100円以上）。
 * 切り下げで余った分は、割合のいちばん大きい種類に100円単位で足す。100円の下限で超えたら、いちばん多い種類から減らす。
 * 合計は決めた額を超えない。分けられなければ null
 */
export function splitBudgetBy(total: number, weights: Partial<Record<SpTargeting, number>>): Partial<Record<SpTargeting, number>> | null {
  if (!Number.isInteger(total) || total < 100) return null;
  const kinds = (["manual", "auto", "product"] as const).filter((k) => {
    const w = weights[k];
    return typeof w === "number" && Number.isInteger(w) && w > 0 && w <= 100;
  });
  if (kinds.length === 0) return null;
  const sum = kinds.reduce((a, k) => a + weights[k]!, 0);
  const out: Partial<Record<SpTargeting, number>> = {};
  for (const k of kinds) out[k] = Math.max(100, Math.floor((total * weights[k]!) / sum / 100) * 100);
  let used = kinds.reduce((a, k) => a + out[k]!, 0);
  // 100円の下限で合計を超えたら、いちばん多い種類から100円ずつ減らす（どれも100円より下にはしない）
  while (used > total) {
    const big = kinds.reduce((a, k) => (out[k]! > out[a]! ? k : a), kinds[0]);
    if (out[big]! <= 100) return null;
    out[big] = out[big]! - 100;
    used -= 100;
  }
  const top = kinds.reduce((a, k) => (weights[k]! > weights[a]! ? k : a), kinds[0]);
  const extra = Math.floor((total - used) / 100) * 100;
  out[top] = out[top]! + extra;
  used += extra;
  return used <= total ? out : null;
}

/** 2つ合わせた1日の予算を分ける：マニュアル 6割・オート 4割（前からの決め方。splitBudgetBy と同じ） */
export function splitBudget(total: number): { manual: number; auto: number } | null {
  if (!Number.isInteger(total) || total < 200) return null;
  const r = splitBudgetBy(total, { manual: 6, auto: 4 });
  return r && r.manual !== undefined && r.auto !== undefined ? { manual: r.manual, auto: r.auto } : null;
}

/** キャンペーン名：呼び名 SPオート 2026-12 */
export function planNames(label: string, month: string): { auto: string; manual: string; product: string } {
  return { auto: `${label} SP${SP_TARGETING_NAME.auto} ${month}`, manual: `${label} SP${SP_TARGETING_NAME.manual} ${month}`, product: `${label} SP${SP_TARGETING_NAME.product} ${month}` };
}
