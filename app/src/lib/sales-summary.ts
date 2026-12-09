import "server-only";
import { query } from "@/lib/db";
import { recentMonths } from "@/lib/gross-profit-calc";
import { getMonthProfit } from "@/lib/gross-profit";
import { summarizeMonth, type MonthSummary } from "@/lib/sales-summary-calc";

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
