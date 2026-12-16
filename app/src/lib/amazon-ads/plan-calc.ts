// 新しい広告の設定を Claude に考えてもらうときの決め方（仕様書 F14）。DB・通信を使わないので、そのままテストできる。
//   ・Claude に渡すのは、出品（機種名・ASIN）・Amazon のおすすめキーワード・今までに売れた検索語句・目標の ACOS だけ（個人情報なし）
//   ・Claude が決めるのは言葉だけ：商品のまとまりの呼び名、キーワードと一致の種類、考えの説明
//   ・予算・入札はプログラムが計算する（ルール5）。Claude の答えの数字は使わない
import type { Prompt } from "@/lib/ai/jobs";
import { LIMITS, type DraftKeyword, type KeywordRec, type MatchType } from "@/lib/amazon-ads/create-calc";

export const PLAN_PROMPT: Prompt = {
  name: "ads_campaign_plan",
  version: 1,
  body: `あなたは、Amazon.co.jp で自作PCを組み立てて売る小さな会社の、広告担当の補佐です。
これから、選んだ出品（同じ商品のバリエーションなど）に、スポンサープロダクト広告のオートとマニュアルのキャンペーンを1つずつ作ります。その設定の言葉の部分を考えてください。
入力は JSON です。products は広告する出品、amazonKeywords は Amazon のおすすめキーワード（クリックの多い順）、provenSearchTerms は今までの広告で注文につながった検索語句、targetAcosPct は目標の ACOS（%）です。

すること：
1. label：キャンペーン名に使う、商品のまとまりの短い呼び名（20字以内。例：「RTX5070 白ケース」）。
2. keywords：マニュアルのキャンペーンで狙うキーワードを 10〜30 個。amazonKeywords と provenSearchTerms から選ぶのを基本にし、足りなければ自分の案を 5 個まで足す（source を "idea" にする）。
   一致の種類（matchType）は、商品にぴったりの具体的な言葉は EXACT、よく使われる組み合わせは PHRASE、広く拾いたい一般的な言葉は BROAD。同じ言葉を複数の一致の種類で入れない。
   商品と関係のない言葉、ほかの会社のブランド名・商標、誤解を招く言葉は入れない。
3. note：この設定にした考えを、代表向けに日本語で 250 字以内。

決まり：
- 金額・入札額・予算額・数字の目標を提案しない（数字はプログラムが決める）。
- 入力にない事実（売れ行き・在庫・価格など）を作らない。
- 答えは次の JSON だけ。前後に説明を書かない。
{"label":"…","keywords":[{"keyword":"…","matchType":"EXACT|PHRASE|BROAD","source":"amazon|proven|idea"}],"note":"…"}`,
};

export const PLAN_LIMITS = { labelMax: 20, keywordsMin: 1, keywordsMax: 30, ideasMax: 5, noteMax: 600, amazonInput: 60, provenInput: 20 } as const;

export type PlanInput = {
  products: { sku: string; name: string; asin: string; fulfillment: string }[];
  amazonKeywords: KeywordRec[];
  provenSearchTerms: { term: string; orders: number; clicks: number }[];
  targetAcosPct: number | null;
};

/** Claude に渡す JSON（数が多いものは上から切る） */
export function planInputJson(p: PlanInput): string {
  return JSON.stringify({
    products: p.products,
    amazonKeywords: p.amazonKeywords.slice(0, PLAN_LIMITS.amazonInput).map((k) => ({ keyword: k.keyword })),
    provenSearchTerms: p.provenSearchTerms.slice(0, PLAN_LIMITS.provenInput),
    targetAcosPct: p.targetAcosPct,
  });
}

export type PlanAnswer = { label: string; keywords: { keyword: string; matchType: MatchType; source: "amazon" | "proven" | "idea" }[]; note: string };

const MATCH: MatchType[] = ["EXACT", "PHRASE", "BROAD"];

/** Claude の答えを確かめる。形のちがう行は捨てる。自分の案は5個まで。足りなければ null */
export function parsePlanAnswer(raw: unknown, input: PlanInput): PlanAnswer | null {
  const o = (raw ?? {}) as { label?: unknown; keywords?: unknown; note?: unknown };
  const label = typeof o.label === "string" ? o.label.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, PLAN_LIMITS.labelMax) : "";
  if (!label) return null;
  const known = new Set([...input.amazonKeywords.map((k) => k.keyword.toLowerCase()), ...input.provenSearchTerms.map((t) => t.term.toLowerCase())]);
  const out: PlanAnswer["keywords"] = [];
  let ideas = 0;
  for (const x of Array.isArray(o.keywords) ? o.keywords : []) {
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
  if (out.length < PLAN_LIMITS.keywordsMin) return null;
  const note = typeof o.note === "string" ? o.note.trim().slice(0, PLAN_LIMITS.noteMax) : "";
  return { label, keywords: out, note };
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

/** 2つ合わせた1日の予算を分ける：マニュアル 6割・オート 4割（100円単位に切り下げ、どちらも100円以上）。合計は決めた額を超えない */
export function splitBudget(total: number): { manual: number; auto: number } | null {
  if (!Number.isInteger(total) || total < 200) return null;
  const manual = Math.max(100, Math.floor((total * 0.6) / 100) * 100);
  const auto = Math.max(100, Math.floor((total - manual) / 100) * 100);
  return manual + auto <= total ? { manual, auto } : null;
}

/** キャンペーン名：呼び名 SPオート 2026-12 */
export function planNames(label: string, month: string): { auto: string; manual: string } {
  return { auto: `${label} SPオート ${month}`, manual: `${label} SPマニュアル ${month}` };
}
