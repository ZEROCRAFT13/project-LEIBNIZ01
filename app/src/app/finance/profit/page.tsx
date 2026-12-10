import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { COST_SOURCE_LABELS, type CostSource } from "@/lib/gross-profit-calc";
import { getMonthProfit, profitMonths, type MissingPart } from "@/lib/gross-profit";

export const metadata: Metadata = { title: "機種ごとの粗利 | ZERO-BIT" };

export default function ProfitPage({ searchParams }: PageProps<"/finance/profit">) {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/finance" className="text-sm text-blue-800 hover:underline">
        ← 売上・入金
      </Link>
      <h1 className="text-2xl font-bold">機種ごとの粗利（Amazon）</h1>
      <Suspense fallback={<Loading />}>
        <Profit searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

/** 円（マイナスは −¥1,000） */
function money(n: number): string {
  if (n === 0) return "¥0";
  return `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
}

const sourceTone: Record<CostSource, "green" | "blue" | "amber" | "red"> = {
  actual: "green",
  purchase: "blue",
  provisional: "amber",
  missing: "red",
};

function monthLabel(m: string): string {
  const [y, mo] = m.split("-");
  return `${y}年${Number(mo)}月`;
}

async function Profit({ searchParams }: { searchParams: PageProps<"/finance/profit">["searchParams"] }) {
  const [, { month: raw }] = await Promise.all([requireFinance("/finance/profit"), searchParams]);
  const months = profitMonths();
  const month = typeof raw === "string" && months.includes(raw) ? raw : months[0];
  const p = await getMonthProfit(month);
  if (!p) return null;

  const missing = new Map<number, MissingPart>();
  for (const r of p.rows) for (const m of r.missingParts) missing.set(m.partModelId, m);

  return (
    <>
      <nav className="flex flex-wrap gap-2" aria-label="月">
        {months.map((m) => (
          <Link
            key={m}
            href={`/finance/profit?month=${m}`}
            aria-current={m === month ? "page" : undefined}
            className={`rounded-md border px-3 py-1.5 text-sm ${
              m === month ? "border-blue-800 bg-blue-800 font-bold text-white" : "border-stone-300 hover:bg-blue-50"
            }`}
          >
            {monthLabel(m)}
          </Link>
        ))}
      </nav>

      <Card title={monthLabel(month)} aside="Amazon の取引の計上日（日本時間）で月を分けています">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm text-stone-600">
            金額はすべて税抜です。粗利 = 売上 ＋ 割引・返金 ＋ 手数料 − 原価。原価は「実際」（組み込んだ部品の記録が揃った個体）→「仕入れの平均」（構成表の型番の、月末までの90日の仕入れ）→「仮の単価」（部品の型番に入れた見積もり）の順で使います。
          </p>
          {!p.totals.grossComplete && (
            <p role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">
              単価が決まっていない部品があり、原価を出せない機種があります（下の「単価が決まっていない部品」）。合計の粗利には入っていません。
            </p>
          )}
          {p.rows.length === 0 ? (
            <p className="text-sm text-stone-600">この月の Amazon の売上はまだありません（売上・入金の画面で取り込みます）。</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[60rem] text-sm">
                <thead>
                  <tr className="border-b border-stone-300 text-left text-stone-600">
                    <th className="py-1 pr-3 font-medium">機種</th>
                    <th className="py-1 pr-3 text-right font-medium">台数</th>
                    <th className="py-1 pr-3 text-right font-medium">売上</th>
                    <th className="py-1 pr-3 text-right font-medium">割引・返金</th>
                    <th className="py-1 pr-3 text-right font-medium">手数料</th>
                    <th className="py-1 pr-3 text-right font-medium">原価</th>
                    <th className="py-1 pr-3 font-medium">原価の出し方</th>
                    <th className="py-1 pr-3 text-right font-medium">粗利</th>
                    <th className="py-1 pr-3 text-right font-medium">1台あたり</th>
                    <th className="py-1 text-right font-medium">粗利率</th>
                  </tr>
                </thead>
                <tbody>
                  {p.rows.map((r) => (
                    <tr key={r.skuId ?? r.code} className="border-b border-stone-100 align-top last:border-0">
                      <td className="py-2 pr-3">
                        <span className="font-mono">{r.code}</span>
                        {r.kind === "parts" && <span className="ml-2 rounded bg-green-100 px-1.5 text-xs text-green-900">部品の出品</span>}
                        <div className="text-xs text-stone-500">{r.name}</div>
                      </td>
                      <td className="py-2 pr-3 text-right">{r.row.units}台</td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">{money(r.sums.sales)}</td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">{money(r.sums.promotion + r.sums.refund)}</td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap text-red-800">{money(r.row.fees)}</td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">{r.row.cost === null ? "—" : money(-r.row.cost)}</td>
                      <td className="py-2 pr-3">
                        <Tag tone={sourceTone[r.row.costSource]}>{COST_SOURCE_LABELS[r.row.costSource]}</Tag>
                        {r.row.actualUnits > 0 && r.row.actualUnits < r.row.units && (
                          <div className="mt-1 text-xs text-stone-500">実際 {r.row.actualUnits}台・残りは見積もり</div>
                        )}
                      </td>
                      <td className={`py-2 pr-3 text-right font-bold whitespace-nowrap ${(r.row.gross ?? 0) < 0 ? "text-red-800" : ""}`}>
                        {r.row.gross === null ? "—" : money(r.row.gross)}
                      </td>
                      <td className="py-2 pr-3 text-right whitespace-nowrap">{r.row.perUnit === null ? "—" : money(r.row.perUnit)}</td>
                      <td className="py-2 text-right whitespace-nowrap">{r.row.marginPct === null ? "—" : `${r.row.marginPct}%`}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-stone-300 font-bold">
                    <td className="py-2 pr-3">合計</td>
                    <td className="py-2 pr-3 text-right">{p.totals.units}台</td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap" colSpan={2}>
                      {money(p.totals.revenue)}
                    </td>
                    <td className="py-2 pr-3 text-right whitespace-nowrap text-red-800">{money(p.totals.fees)}</td>
                    <td className="py-2 pr-3" colSpan={2} />
                    <td className="py-2 pr-3 text-right whitespace-nowrap">
                      {money(p.totals.gross)}
                      {!p.totals.grossComplete && <span className="text-xs font-normal text-stone-500">（一部除く）</span>}
                    </td>
                    <td className="py-2" colSpan={2} />
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </Card>

      <Card title="機種に割り振らない費用" aside="出品にひもづかない取引">
        <div className="flex flex-col gap-2 px-5 py-4 text-sm">
          <dl className="grid max-w-md grid-cols-[1fr_auto] gap-x-6 gap-y-1">
            <dt>広告費</dt>
            <dd className="text-right">{money(p.unallocated.ads)}</dd>
            <dt>Amazon 手数料（月額など）</dt>
            <dd className="text-right">{money(p.unallocated.amazonFees)}</dd>
            <dt>FBA 手数料（保管など）</dt>
            <dd className="text-right">{money(p.unallocated.fbaFees)}</dd>
            <dt>割引・クーポンの費用</dt>
            <dd className="text-right">{money(p.unallocated.promotion)}</dd>
            <dt>その他</dt>
            <dd className="text-right">{money(p.unallocated.other + p.unallocated.sales + p.unallocated.refund)}</dd>
            <dt className="border-t border-stone-300 pt-1 font-bold">粗利からこれを引いた額</dt>
            <dd className="border-t border-stone-300 pt-1 text-right font-bold">{money(p.totals.afterUnallocated)}</dd>
          </dl>
          <p className="text-stone-600">広告費は、広告 API がつながったら機種ごとに分けます。</p>
        </div>
      </Card>

      {missing.size > 0 && (
        <Card title="単価が決まっていない部品" aside="仕入れの記録も仮の単価もない型番">
          <div className="flex flex-col gap-2 px-5 py-4 text-sm">
            <p className="text-stone-600">型番を開いて「仮の単価（税抜）」を入れると、原価を見積もれます（構成表の枠に型番がいくつかあるときは、どれか1つで足ります）。</p>
            <ul className="flex flex-col gap-1">
              {[...missing.values()].map((m) => (
                <li key={m.partModelId}>
                  <span className="mr-2 text-stone-500">{m.slot}</span>
                  <Link href={`/settings/parts/${m.partModelId}`} className="font-mono text-blue-800 hover:underline">
                    {m.modelNo}
                  </Link>
                  <span className="ml-2 text-stone-600">{m.name}</span>
                </li>
              ))}
            </ul>
          </div>
        </Card>
      )}
    </>
  );
}
