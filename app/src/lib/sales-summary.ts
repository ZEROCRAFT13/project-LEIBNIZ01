import "server-only";
import { query } from "@/lib/db";
import { recentMonths } from "@/lib/gross-profit-calc";
import { getMonthProfit } from "@/lib/gross-profit";
import { expenseItems } from "@/lib/expenses";
import { partSaleMonths } from "@/lib/part-sales";
import { businessMonth, summarizeMonth, type BusinessMonth, type MonthSummary } from "@/lib/sales-summary-calc";

// 売上サマリー（Amazon。仕様書 F14）。月の分け方は機種ごとの粗利と同じ（Amazon の取引の計上日、日本時間）。

export const SUMMARY_MONTHS = 12;

/** 日本時間の今月から、新しい順に12か月分 */
export function summaryMonths(now: Date = new Date()): string[] {
  return recentMonths(now, SUMMARY_MONTHS);
}

/** 月ごとのまとめ（新しい順） */
export async function getSalesSummary(months: string[] = summaryMonths()): Promise<MonthSummary[]> {
  const out: MonthSummary[] = [];
  for (const m of months) {
    const p = await getMonthProfit(m);
    if (p) out.push(summarizeMonth(p));
  }
  return out;
}

/** 取り込んだ Amazon の取引の、いちばん新しい計上日時（取り込みがなければ null） */
export async function latestPostedAt(): Promise<Date | null> {
  const [r] = await query<{ at: Date | null }>(`SELECT max(posted_at) AS at FROM core.amazon_transactions`);
  return r?.at ?? null;
}

/** 月ごとの事業全体（貢献利益 ＋ 部品の販売の差 − 経費）。summaries と同じ並び */
export async function getBusinessSummary(summaries: MonthSummary[]): Promise<BusinessMonth[]> {
  const months = summaries.map((s) => s.month);
  const [items, partSales] = await Promise.all([expenseItems(months), partSaleMonths(months)]);
  return summaries.map((s) => businessMonth(s, items, partSales));
}
