// 検索語句の関連性での除外の決まり（広告運用 追加設計書 4章）。DB を使わない。
//   ・対象：クリック3回以上・注文0件の検索語句（PC の広告）。実績が貯まる前でも、商品と関係のない語句を除外するため
//   ・Claude には語句とシリーズの商品情報（シリーズ名・機種名）だけを渡す。仕分けは「関係ない／判断できない／関係ある」
//   ・守る語句（自社のブランド名・シリーズ名・PC を表す言葉を含む）は、Claude の答えに関係なく「関係ない」にしない
import { PC_WORDS } from "@/lib/amazon-ads/judge-calc";

export const RELEVANCE = { minClicks: 3, maxTermsPerRun: 200, maxReason: 120 } as const;
export type Verdict = "unrelated" | "unsure" | "related";

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
export const termNorm = norm;

/** 守る語句か（ブランド名・シリーズ名・PC を表す言葉を含む） */
export function isProtectedTerm(term: string, protectWords: string[]): boolean {
  const t = norm(term).replace(/\s+/g, "");
  return [...PC_WORDS, ...protectWords].some((w) => {
    const x = norm(w).replace(/\s+/g, "");
    return x.length >= 2 && t.includes(x);
  });
}

/** Claude の答えを読む：知っている番号だけ、決まった言葉だけ。守る語句の「関係ない」は「判断できない」に直す */
export function parseRelevance(
  body: unknown,
  terms: { id: number; term: string }[],
  protectWords: string[],
  numbersOk: (s: string) => boolean,
): { verdicts: Map<number, { verdict: Verdict; reason: string }>; dropped: number; protectedCount: number } {
  const byId = new Map(terms.map((t) => [t.id, t.term]));
  const out = new Map<number, { verdict: Verdict; reason: string }>();
  let dropped = 0;
  let protectedCount = 0;
  const list = (body as { terms?: unknown })?.terms;
  for (const r of Array.isArray(list) ? list : []) {
    const o = (r ?? {}) as Record<string, unknown>;
    const id = typeof o.id === "number" ? o.id : NaN;
    const term = byId.get(id);
    const verdict = o.verdict === "unrelated" || o.verdict === "unsure" || o.verdict === "related" ? o.verdict : null;
    if (!term || !verdict || out.has(id)) {
      dropped += 1;
      continue;
    }
    let reason = typeof o.reason === "string" ? o.reason.trim().slice(0, RELEVANCE.maxReason) : "";
    if (reason && !numbersOk(reason)) reason = "";
    let v: Verdict = verdict;
    if (v === "unrelated" && isProtectedTerm(term, protectWords)) {
      v = "unsure";
      protectedCount += 1;
    }
    if (v === "unrelated" && reason === "") v = "unsure"; // 理由のない除外は出さない
    out.set(id, { verdict: v, reason });
  }
  return { verdicts: out, dropped, protectedCount };
}
