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

// ---------- 関連性の除外を自動にするかの材料（追加設計書 11章） ----------

/** 自動にしてよいかの目安：直近の4週（終わった週）が続けて、決めた案が5件以上・承認した割合が9割を超える */
export const AUTO_RULE = { weeks: 4, minDecided: 5, overPct: 90 } as const;

export type RateWeek = { week: string; approved: number; rejected: number; expired: number; ratePct: number | null };

/**
 * 関連性の除外の案を週（月曜はじまり、日本時間）ごとにまとめる。承認＝反映した・反映に失敗した（承認はした）。
 * 承認した割合 ＝ 承認 ÷（承認＋却下）。期限切れ（決めないまま作り直した）は割合に入れない
 */
export function weeklyRelevanceRate(rows: { week: string; status: string }[]): RateWeek[] {
  const by = new Map<string, RateWeek>();
  for (const r of rows) {
    const w = by.get(r.week) ?? { week: r.week, approved: 0, rejected: 0, expired: 0, ratePct: null };
    if (r.status === "applied" || r.status === "failed") w.approved += 1;
    else if (r.status === "rejected") w.rejected += 1;
    else if (r.status === "expired") w.expired += 1;
    by.set(r.week, w);
  }
  return [...by.values()]
    .map((w) => {
      const d = w.approved + w.rejected;
      return { ...w, ratePct: d > 0 ? Math.round((w.approved / d) * 1000) / 10 : null };
    })
    .sort((a, b) => (a.week < b.week ? 1 : -1));
}

/** 終わった週（今週より前）の直近4週が、続けて目安を満たすか。満たした週の数も返す */
export function autoReady(weeks: RateWeek[], thisWeek: string): { ready: boolean; streak: number } {
  const done = weeks.filter((w) => w.week < thisWeek); // 新しい順
  let streak = 0;
  for (const w of done) {
    const ok = w.approved + w.rejected >= AUTO_RULE.minDecided && w.ratePct !== null && w.ratePct > AUTO_RULE.overPct;
    if (!ok) break;
    streak += 1;
  }
  return { ready: streak >= AUTO_RULE.weeks, streak: Math.min(streak, AUTO_RULE.weeks) };
}
