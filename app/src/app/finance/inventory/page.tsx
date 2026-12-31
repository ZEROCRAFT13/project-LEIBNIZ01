import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CloseMonthForm } from "@/components/inventory/close-month";
import { Card, Loading } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { todayJst, yen, ymdHm } from "@/lib/format";
import { getValuation, lateStock, listCloses } from "@/lib/inventory";
import { INVENTORY_CATEGORIES, inventoryCategoryLabel, previousMonth } from "@/lib/inventory-calc";

export const metadata: Metadata = { title: "在庫の評価" };

export default function InventoryPage() {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">在庫の評価（棚卸）</h1>
        <Link href="/finance" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
          ← 売上・入金
        </Link>
      </div>
      <Suspense fallback={<Loading />}>
        <Inventory />
      </Suspense>
    </main>
  );
}

async function Inventory() {
  await requireFinance("/finance/inventory");
  const today = todayJst();
  const [v, closes, late] = await Promise.all([getValuation(), listCloses(), lateStock()]);
  const prev = previousMonth(today);
  const prevClosed = closes.some((c) => c.month === prev);

  return (
    <>
      <Card title="今の在庫の評価" aside={`${today} 時点`}>
        <div className="flex flex-col gap-3 px-5 py-4">
          <table className="w-full text-sm">
            <thead className="text-left text-stone-600">
              <tr>
                <th className="py-1 font-medium">区分</th>
                <th className="py-1 text-right font-medium">部品1個ずつの原価（社内）</th>
                <th className="py-1 text-right font-medium">最終仕入原価法</th>
              </tr>
            </thead>
            <tbody>
              {INVENTORY_CATEGORIES.map((c) => (
                <tr key={c} className="border-t border-stone-100">
                  <td className="py-1">{inventoryCategoryLabel[c]}</td>
                  <td className="py-1 text-right font-mono">{yen(v.categories[c].actual)}</td>
                  <td className="py-1 text-right font-mono">{yen(v.categories[c].lastCost)}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-stone-300 font-bold">
                <td className="py-1">合計</td>
                <td className="py-1 text-right font-mono">{yen(v.total.actual)}</td>
                <td className="py-1 text-right font-mono">{yen(v.total.lastCost)}</td>
              </tr>
              <tr className="border-t border-stone-100 text-stone-600">
                <td className="py-1">代行業者への前払いの残高（在庫とは別）</td>
                <td className="py-1 text-right font-mono" colSpan={2}>
                  {yen(v.prepaid)}
                </td>
              </tr>
            </tbody>
          </table>
          <p className="text-sm text-stone-600">
            社内の画面は部品1個ずつの原価（税抜の本体＋振り分けた送料・諸費用）。freee に記帳する棚卸の額は、評価方法の届出をしないため最終仕入原価法（型番ごとの直近の仕入れの1個の原価×数）でも出しています。どちらを記帳するかは税理士と確かめてください。
            {v.fallbackModels > 0 && ` 仕入れの記録がない型番が ${v.fallbackModels}件あり、最終仕入原価法でも部品1個ずつの原価で数えています。`}
          </p>
        </div>
      </Card>

      <Card title="月の締め" aside="毎月1〜3日の朝に、前の月を自動で締めます">
        <div className="flex flex-col gap-3 px-5 py-4">
          {!prevClosed && <CloseMonthForm month={prev} />}
          {closes.length === 0 ? (
            <p className="text-sm text-stone-600">まだ締めた月はありません。</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-left text-stone-600">
                <tr>
                  <th className="py-1 font-medium">月</th>
                  <th className="py-1 text-right font-medium">部品</th>
                  <th className="py-1 text-right font-medium">仕掛品</th>
                  <th className="py-1 text-right font-medium">製品</th>
                  <th className="py-1 text-right font-medium">未着品</th>
                  <th className="py-1 text-right font-medium">合計（社内）</th>
                  <th className="py-1 text-right font-medium">合計（最終仕入原価法）</th>
                  <th className="py-1 font-medium">締めた</th>
                </tr>
              </thead>
              <tbody>
                {closes.map((c) => (
                  <tr key={c.month} className="border-t border-stone-100">
                    <td className="py-1">{c.month.slice(0, 7)}</td>
                    <td className="py-1 text-right font-mono">{yen(c.values.categories.parts.actual + c.values.categories.rma.actual)}</td>
                    <td className="py-1 text-right font-mono">{yen(c.values.categories.wip.actual)}</td>
                    <td className="py-1 text-right font-mono">{yen(c.values.categories.products.actual)}</td>
                    <td className="py-1 text-right font-mono">{yen(c.values.categories.in_transit.actual)}</td>
                    <td className="py-1 text-right font-mono font-bold">{yen(c.values.total.actual)}</td>
                    <td className="py-1 text-right font-mono">{yen(c.values.total.lastCost)}</td>
                    <td className="py-1 text-stone-600">
                      {ymdHm(c.closedAt)}（{c.closedBy}）
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {closes.map((c) => {
            const l = late.find((x) => x.month === c.month);
            return (
              l && (
                <div key={c.month} className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
                  <p className="font-bold">{c.month.slice(0, 7)} の末にあって、締めたあとで在庫に入れた部品：{l.count}個</p>
                  <p>
                    社内：締めた額 {yen(c.values.total.actual)} ＋ あとから {yen(l.actual)} ＝ {yen(c.values.total.actual + l.actual)}
                  </p>
                  <p>
                    最終仕入原価法：締めた額 {yen(c.values.total.lastCost)} ＋ あとから {yen(l.lastCost)} ＝ {yen(c.values.total.lastCost + l.lastCost)}
                  </p>
                </div>
              )
            );
          })}
          <p className="text-sm text-stone-600">締めた月の数字は、あとから原価が確定しても変えません（差は翌月に出ます）。</p>
        </div>
      </Card>

      <Card title="型番ごと（部品・仕掛品・製品の中の部品）" aside="原価の大きい順">
        {v.byModel.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">在庫はありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-stone-50 text-left text-stone-600">
                <tr>
                  <th className="px-4 py-2 font-medium">型番</th>
                  <th className="px-4 py-2 text-right font-medium">数</th>
                  <th className="px-4 py-2 text-right font-medium">原価の合計（社内）</th>
                  <th className="px-4 py-2 text-right font-medium">直近の仕入れの1個の原価</th>
                </tr>
              </thead>
              <tbody>
                {v.byModel.map((m) => (
                  <tr key={m.partModelId} className="border-t border-stone-100">
                    <td className="px-4 py-2">
                      <Link href={`/settings/parts/${m.partModelId}`} className="text-blue-800 underline">
                        {m.name}
                      </Link>{" "}
                      <span className="font-mono text-stone-600">{m.modelNo}</span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono">{m.count}</td>
                    <td className="px-4 py-2 text-right font-mono">{yen(m.actual)}</td>
                    <td className="px-4 py-2 text-right font-mono">{m.lastUnit === null ? "—" : yen(m.lastUnit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
