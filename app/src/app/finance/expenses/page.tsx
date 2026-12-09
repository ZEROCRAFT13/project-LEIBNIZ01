import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ManualExpenseForm, RemoveManualExpense } from "@/components/expenses/manual-expense";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { expenseItems, listExpenseCategories, listMonthExpenses } from "@/lib/expenses";
import { todayJst, yen, ymd } from "@/lib/format";
import { businessMonth } from "@/lib/sales-summary-calc";
import { summaryMonths } from "@/lib/sales-summary";

export const metadata: Metadata = { title: "経費 | ZERO-BIT" };

export default function ExpensesPage({ searchParams }: PageProps<"/finance/expenses">) {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">経費</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/sales" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            売上サマリー →
          </Link>
          <Link href="/settings/expenses" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            区分とルール →
          </Link>
        </div>
      </div>
      <Suspense fallback={<Loading />}>
        <Expenses searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

function monthLabel(m: string): string {
  const [y, mo] = m.split("-");
  return `${y}年${Number(mo)}月`;
}

async function Expenses({ searchParams }: { searchParams: PageProps<"/finance/expenses">["searchParams"] }) {
  const [, { month: raw }] = await Promise.all([requireFinance("/finance/expenses"), searchParams]);
  const months = summaryMonths();
  const month = typeof raw === "string" && months.includes(raw) ? raw : months[0];
  const [entries, items, categories] = await Promise.all([listMonthExpenses(month), expenseItems([month]), listExpenseCategories()]);
  const totals = businessMonth({ month, contribution: 0 }, items);
  const today = todayJst();

  return (
    <>
      <p className="text-sm text-stone-700">
        仕入れでない事業の支払いです（管理会計。記帳とは別）。口座の出金は「
        <Link href="/finance/statements?status=unmatched" className="text-blue-800 underline">
          口座・カードの明細
        </Link>
        」で区分を付けると、ここに入ります。口座を通らない支払い（現金・ほかのカード）や、個人への支払い（外注費など）は下で手で入れてください。自社用に払い出した部品も、払い出した月にここに入ります。売上サマリーでは税抜にして数えます（区分ごとに設定）。
      </p>

      <nav className="flex flex-wrap gap-2" aria-label="月">
        {months.map((m) => (
          <Link
            key={m}
            href={`/finance/expenses?month=${m}`}
            aria-current={m === month ? "page" : undefined}
            className={`rounded-md border px-3 py-1.5 text-sm ${
              m === month ? "border-blue-800 bg-blue-800 font-bold text-white" : "border-stone-300 hover:bg-blue-50"
            }`}
          >
            {monthLabel(m)}
          </Link>
        ))}
      </nav>

      <Card title="手で入れる">
        <div className="px-5 py-4">
          <ManualExpenseForm categories={categories.filter((c) => c.active).map((c) => ({ id: c.id, name: c.name }))} today={today} />
        </div>
      </Card>

      <Card title={`${monthLabel(month)}の経費`} aside={`払った額 ${yen(totals.expenses.reduce((a, e) => a + e.paid, 0))}・税抜 ${yen(totals.expenseTotal)}`}>
        <div className="flex flex-col gap-4 px-5 py-4">
          {totals.expenses.length > 0 && (
            <dl className="grid max-w-md grid-cols-[1fr_auto_auto] gap-x-6 gap-y-1 text-sm tabular-nums">
              <dt className="text-stone-600">区分</dt>
              <dd className="text-right text-stone-600">払った額</dd>
              <dd className="text-right text-stone-600">税抜</dd>
              {totals.expenses.map((e) => (
                <div key={e.categoryId} className="contents">
                  <dt>{e.category}</dt>
                  <dd className="text-right">{yen(e.paid)}</dd>
                  <dd className="text-right">{yen(e.amount)}</dd>
                </div>
              ))}
            </dl>
          )}
          {entries.length === 0 ? (
            <p className="text-sm text-stone-600">この月の経費はまだありません。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="border-b border-stone-300 text-left text-stone-600">
                    <th className="py-1 pr-3 font-medium">日付</th>
                    <th className="py-1 pr-3 font-medium">区分</th>
                    <th className="py-1 pr-3 text-right font-medium">払った額</th>
                    <th className="py-1 pr-3 font-medium">摘要・メモ</th>
                    <th className="py-1 font-medium">どこから</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((e) => (
                    <tr key={`${e.kind}-${e.id}`} className="border-b border-stone-100 last:border-0">
                      <td className="py-2 pr-3 whitespace-nowrap">{ymd(e.date)}</td>
                      <td className="py-2 pr-3">{e.category}</td>
                      <td className="py-2 pr-3 text-right font-mono">{yen(e.amount)}</td>
                      <td className="py-2 pr-3">{e.text || "—"}</td>
                      <td className="py-2 whitespace-nowrap">
                        {e.kind === "statement" ? (
                          <Link href={`/finance/statements/${e.id}`} className="text-blue-800 underline">
                            口座の明細
                          </Link>
                        ) : e.kind === "internal" ? (
                          <Link href="/internal" className="text-blue-800 underline">
                            自社用の部品（税抜の原価）
                          </Link>
                        ) : (
                          <span className="flex items-center gap-2">
                            <Tag tone="gray">手入力</Tag>
                            <RemoveManualExpense id={e.id} />
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>
    </>
  );
}
