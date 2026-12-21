import "server-only";
import { callClaude, claudeReady } from "@/lib/ai/claude";
import { extractJson, numbersFromInput } from "@/lib/ai/claude-calc";
import type { Prompt } from "@/lib/ai/jobs";
import { addDays } from "@/lib/amazon-ads/calc";
import { diagnosisMetrics, inBudgetPct, irrelevantCostPct, parseDiagnosis, weekStart, type DiagnosisMetrics, type PeriodNumbers } from "@/lib/amazon-ads/policy-calc";
import { campaignSeriesKeys, getSeriesPolicies } from "@/lib/amazon-ads/policy";
import { termNorm } from "@/lib/amazon-ads/relevance-calc";
import { unrelatedTerms } from "@/lib/amazon-ads/relevance";
import { loadSeries } from "@/lib/amazon-ads/series";
import { query, withActor } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { createTask, findOpenTask } from "@/lib/tasks";

// 週1回の診断：広告かページか（広告運用 追加設計書 9章）。月曜に、シリーズごとに1枚の報告を作り、代表の ToDo にする。読むだけで Amazon へは何も送らない。
//   ・数字はプログラムが集計する（直近4週とその前の4週）。Claude には集計した表だけを渡し（個人情報なし）、
//     「広告で直すこと」「ページで直すこと」を各3つまで書かせる。入力にない数字が入った文は捨てる
//   ・Claude の鍵がない環境では、数字だけの報告を作る

export const DIAGNOSIS_PROMPT: Prompt = {
  name: "ads_weekly_diagnosis",
  version: 2,
  body: `あなたは、Amazon.co.jp でゲーミングPCを組み立てて売る小さな会社の、広告と商品ページの改善の補佐です。
入力はシリーズ（親 ASIN）ごとの、直近4週（now）とその前の4週（prev）の数字です。
- ctrPct：広告のクリック率（表示 → クリック）。悪ければ、検索結果で見えるメイン画像・タイトル・価格を疑う
- adCvrPct：広告の成約率（クリック → 注文）。悪ければ、商品ページの中身・価格・レビューを疑う
- pageCvrPct：ページ全体の成約率（セッション → 注文の数）。広告以外も含めたページの力
- organicSessions：セッションから広告のクリックを引いた目安（数え方がちがうもの同士なので目安）
- tacosPct：広告費 ÷ 全体の売上
- irrelevantCostPct（now だけ）：関係ないと仕分けた検索語句に使った広告費の割合。高ければ除外のキーワードを疑う
- inBudgetPct（now だけ）：予算内で配信できた時間の割合。低ければ、予算が足りず1日の途中で止まっている（予算か入札を疑う）
- targetTacosPct：代表が決めた TACoS の目標（なければ null）
シリーズごとに「広告で直すこと（adFixes）」と「ページで直すこと（pageFixes）」を、それぞれ3つまで、短い日本語で書いてください。
根拠の数字を入れてください。数字は入力にあるものだけを使い、自分で計算した数字・新しい数字は書かないでください。
数字が少なくて言えないときは、無理に書かず空の配列にしてください。
答えは次の JSON だけにしてください：
{"series":[{"key":"<入力の key>","adFixes":["…"],"pageFixes":["…"]}]}`,
};

export type DiagnosisResult = { ran: boolean; reason?: string; series?: number; ai?: "ok" | "skipped" | "failed"; dropped?: number };

async function periodNumbers(start: string, end: string): Promise<{ names: Map<string, string>; numbers: Map<string, PeriodNumbers> }> {
  const s = await loadSeries(start, end);
  const traffic = await query<{ asin: string; sessions: number; units: number }>(
    `SELECT asin, sum(sessions)::int AS sessions, sum(units)::int AS units FROM core.asin_traffic_daily WHERE metric_date BETWEEN $1 AND $2 GROUP BY asin`,
    [start, end],
  );
  const names = new Map<string, string>();
  const numbers = new Map<string, PeriodNumbers>();
  const get = (key: string): PeriodNumbers => {
    let n = numbers.get(key);
    if (!n) numbers.set(key, (n = { impressions: 0, clicks: 0, cost: 0, adOrders: 0, adSales: 0, sessions: 0, units: 0, totalSales: 0 }));
    return n;
  };
  for (const r of s.rows) {
    names.set(r.key, r.name);
    Object.assign(get(r.key), { impressions: r.impressions, clicks: r.clicks, cost: r.cost, adOrders: r.adOrders, adSales: r.adSales, totalSales: r.totalSales });
  }
  for (const t of traffic) {
    const ref = s.byAsin.get(t.asin);
    if (!ref) continue;
    names.set(ref.key, ref.name);
    const n = get(ref.key);
    n.sessions += t.sessions;
    n.units += t.units;
  }
  return { names, numbers };
}

/** 月曜（日本時間）に、その週の診断がまだなければ作る。force なら曜日を問わずその週のぶんを作り直す */
export async function runDiagnosisIfDue(now: Date = new Date(), opts: { force?: boolean; f?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<DiagnosisResult> {
  const today = todayJst(now);
  const week = weekStart(today);
  if (!opts.force) {
    if (today !== week) return { ran: false, reason: "月曜だけ作る" };
    const [done] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.ad_diagnoses WHERE week_start = $1`, [week]);
    if ((done?.n ?? 0) > 0) return { ran: false, reason: "今週はもう作った" };
  }
  const end = addDays(week, -1);
  const nowP = await periodNumbers(addDays(end, -27), end);
  const prevP = await periodNumbers(addDays(end, -55), addDays(end, -28));
  const policies = await getSeriesPolicies();
  const keys = [...new Set([...nowP.numbers.keys()])].filter((k) => {
    const n = nowP.numbers.get(k)!;
    return n.clicks > 0 || n.sessions > 0;
  });
  if (keys.length === 0) return { ran: false, reason: "まだ材料（広告した商品の実績・ビジネスレポート）がない" };
  const rows = keys.map((key) => {
    const zero: PeriodNumbers = { impressions: 0, clicks: 0, cost: 0, adOrders: 0, adSales: 0, sessions: 0, units: 0, totalSales: 0 };
    return {
      key,
      name: nowP.names.get(key) ?? key,
      now: diagnosisMetrics(nowP.numbers.get(key)!),
      prev: diagnosisMetrics(prevP.numbers.get(key) ?? zero),
      targetTacosPct: policies.get(key)?.tacosTargetPct ?? null,
    };
  });

  // 関係ない語句に使った広告費の割合・予算内で配信できた時間の割合（直近28日。追加設計書 9章）
  const [campSeries, unrelated, termCosts, usage] = await Promise.all([
    campaignSeriesKeys(),
    unrelatedTerms(),
    query<{ campaign_id: string; search_term: string; cost: number }>(
      `SELECT campaign_id, search_term, sum(cost)::bigint AS cost FROM core.ad_search_term_daily WHERE metric_date BETWEEN $1 AND $2 GROUP BY campaign_id, search_term`,
      [addDays(end, -27), end],
    ),
    query<{ campaign_id: string; usage_pct: string }>(
      `SELECT campaign_id, usage_pct FROM core.ad_budget_usage WHERE captured_at >= ($1::date - interval '9 hours') AND captured_at < ($2::date + interval '15 hours')`,
      [addDays(end, -27), end],
    ),
  ]);
  const termsBy = new Map<string, { cost: number; unrelated: boolean }[]>();
  for (const t of termCosts) {
    const key = campSeries.get(t.campaign_id);
    if (!key) continue;
    const list = termsBy.get(key) ?? [];
    list.push({ cost: Number(t.cost), unrelated: unrelated.has(`${key}\u0000${termNorm(t.search_term)}`) });
    termsBy.set(key, list);
  }
  const usageBy = new Map<string, number[]>();
  for (const u of usage) {
    const key = campSeries.get(u.campaign_id);
    if (!key) continue;
    const list = usageBy.get(key) ?? [];
    list.push(Number(u.usage_pct));
    usageBy.set(key, list);
  }
  for (const r of rows) {
    r.now.irrelevantCostPct = irrelevantCostPct(termsBy.get(r.key) ?? []);
    r.now.inBudgetPct = inBudgetPct(usageBy.get(r.key) ?? []);
  }

  let fixes = new Map<string, { ad: string[]; page: string[] }>();
  let ai: "ok" | "skipped" | "failed" = "skipped";
  let aiCallId: number | null = null;
  let dropped = 0;
  const env = opts.env ?? process.env;
  if (claudeReady(env)) {
    const input = JSON.stringify({ week, series: rows });
    const r = await callClaude({ purpose: "ads_weekly_diagnosis", prompt: DIAGNOSIS_PROMPT, input, maxTokens: 6000 }, opts.f ?? fetch, env);
    if (r.ok) {
      const v = parseDiagnosis(extractJson(r.text), new Set(keys), (s) => numbersFromInput(s, input));
      fixes = v.bySeries;
      dropped = v.dropped;
      aiCallId = r.aiCallId ?? null;
      ai = "ok";
    } else ai = "failed";
  }

  await withActor({ kind: "system" }, async (c) => {
    for (const r of rows) {
      const f = fixes.get(r.key) ?? { ad: [], page: [] };
      const metrics: { now: DiagnosisMetrics; prev: DiagnosisMetrics; targetTacosPct: number | null } = { now: r.now, prev: r.prev, targetTacosPct: r.targetTacosPct };
      await c.query(
        `INSERT INTO core.ad_diagnoses (week_start, series_key, series_name, metrics, ad_fixes, page_fixes, ai_call_id) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (week_start, series_key) DO UPDATE SET series_name = $3, metrics = $4, ad_fixes = $5, page_fixes = $6, ai_call_id = $7, created_at = now()`,
        [week, r.key, r.name.slice(0, 200), JSON.stringify(metrics), JSON.stringify(f.ad), JSON.stringify(f.page), aiCallId],
      );
    }
    const ref = `ads-diagnosis:${week}`;
    if (!(await findOpenTask(c, "ai", ref)))
      await createTask(c, { kind: "system" }, {
        title: `広告の週1回の診断を見る（${week} の週・${rows.length}シリーズ）`,
        description: "「広告の運用」の「週1回の診断」に、シリーズごとの数字と、広告で直すこと・ページで直すことが出ています。読むだけで、Amazon へは何も送っていません。",
        roleCode: "ceo",
        sourceKind: "ai",
        sourceRef: ref,
      });
  });
  return { ran: true, series: rows.length, ai, dropped };
}

export type DiagnosisRow = { seriesKey: string; seriesName: string; metrics: { now: DiagnosisMetrics; prev: DiagnosisMetrics; targetTacosPct: number | null }; adFixes: string[]; pageFixes: string[] };

/** いちばん新しい週の診断 */
export async function latestDiagnosis(): Promise<{ week: string; rows: DiagnosisRow[] } | null> {
  const [w] = await query<{ week: string }>(`SELECT max(week_start)::text AS week FROM core.ad_diagnoses`);
  if (!w?.week) return null;
  const rows = await query<DiagnosisRow>(
    `SELECT series_key AS "seriesKey", series_name AS "seriesName", metrics, ad_fixes AS "adFixes", page_fixes AS "pageFixes"
       FROM core.ad_diagnoses WHERE week_start = $1 ORDER BY (metrics #>> '{now,cost}')::numeric DESC NULLS LAST, series_name`,
    [w.week],
  );
  return { week: w.week, rows };
}
