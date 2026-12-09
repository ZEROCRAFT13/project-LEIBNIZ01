import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { MonthBarChart } from "@/components/month-bar-chart";
import { Card, Loading } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { changePct, type MonthSummary } from "@/lib/sales-summary-calc";
import { getBusinessSummary, getSalesSummary, latestPostedAt, summaryMonths } from "@/lib/sales-summary";

export const metadata: Metadata = { title: "売上サマリー | ZERO-BIT" };

export default function SalesPage({ searchParams }: PageProps<"/sales">) {
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">売上サマリー</h1>
        <div className="flex flex-wrap gap-2">
          <Link href="/finance/profit" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            機種ごとの粗利 →
          </Link>
          <Link href="/finance" className="flex h-11 items-center rounded-md border border-blue-800 px-4 font-bold text-blue-800">
            売上・入金 →
          </Link>
        </div>
      </div>
      <nav className="flex gap-1 border-b border-stone-300" aria-label="販売チャネル">
        <span aria-current="page" className="border-b-2 border-blue-800 px-4 py-2 font-bold text-blue-900">
          Amazon
        </span>
        <span className="px-4 py-2 text-stone-400" title="直販を始めたら足します">
          直販（まだありません）
        </span>
      </nav>
      <Suspense fallback={<Loading />}>
        <Summary searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

/** 円（マイナスは −¥1,000） */
function money(n: number): string {
  if (n === 0) return "¥0";
  return `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
}

function monthLabel(m: string): string {
  const [y, mo] = m.split("-");
  return `${y}年${Number(mo)}月`;
}

function shortMonth(m: string): string {
  return `${Number(m.split("-")[1])}月`;
}

/** 前の月からの増減の表示（費用は増えると悪いので色を逆にする） */
function Change({ now, prev, costLike = false }: { now: number; prev: number | undefined; costLike?: boolean }) {
  if (prev === undefined) return null;
  const c = changePct(now, prev);
  if (c === null) return <span className="text-stone-500">前月 {money(prev)}</span>;
  const good = costLike ? c <= 0 : c >= 0;
  return (
    <span className={good ? "text-green-800" : "text-red-800"}>
      前月比 {c > 0 ? "+" : ""}
      {c}%
    </span>
  );
}

function Tile({ label, value, sub, children }: { label: string; value: string; sub?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-stone-300 bg-white px-4 py-3">
      <span className="text-sm text-stone-600">{label}</span>
      <span className="text-2xl font-bold tabular-nums">{value}</span>
      {sub && <span className="text-sm text-stone-600">{sub}</span>}
      <span className="text-sm">{children}</span>
    </div>
  );
}

async function Summary({ searchParams }: { searchParams: PageProps<"/sales">["searchParams"] }) {
  const [, { month: raw }] = await Promise.all([requireFinance("/sales"), searchParams]);
  const months = summaryMonths();
  const month = typeof raw === "string" && months.includes(raw) ? raw : months[0];
  const [all, latest] = await Promise.all([getSalesSummary(months), latestPostedAt()]);
  const business = await getBusinessSummary(all);
  const i = all.findIndex((s) => s.month === month);
  const cur = all[i];
  const prev: MonthSummary | undefined = all[i + 1];
  const biz = business[i];
  const prevBiz = business[i + 1];
  // Amazon の取引か経費のある月
  const active = (k: number) => all[k].hasData || business[k].expenses.length > 0 || business[k].partSales.revenue > 0;
  const curActive = i >= 0 && active(i);
  const prevActive = i + 1 < all.length && active(i + 1);

  const chartBars = [...all.keys()].reverse().map((k) => ({
    month: all[k].month,
    label: shortMonth(all[k].month),
    value: active(k) ? business[k].businessProfit : null,
    href: `/sales?month=${all[k].month}`,
    title: `${monthLabel(all[k].month)}：事業全体の利益 ${money(business[k].businessProfit)}（貢献利益 ${money(all[k].contribution)}、経費 ${money(business[k].expenseTotal)}）`,
  }));
  const newestIdx = [...all.keys()].find((k) => active(k));

  return (
    <>
      <p className="text-sm text-stone-600">
        Amazon の取引の計上日（日本時間）、経費は払った日で月を分けています。金額はすべて税抜です。
        {latest ? `取り込んだ取引は ${ymdHm(latest)} の分まで。` : "まだ Amazon の取引を取り込んでいません（売上・入金の画面で取り込みます）。"}
      </p>

      <nav className="flex flex-wrap gap-2" aria-label="月">
        {months.map((m) => (
          <Link
            key={m}
            href={`/sales?month=${m}`}
            aria-current={m === month ? "page" : undefined}
            className={`rounded-md border px-3 py-1.5 text-sm ${
              m === month ? "border-blue-800 bg-blue-800 font-bold text-white" : "border-stone-300 hover:bg-blue-50"
            }`}
          >
            {monthLabel(m)}
          </Link>
        ))}
      </nav>

      {!curActive ? (
        <Card title={monthLabel(month)}>
          <p className="px-5 py-4 text-sm text-stone-600">この月の Amazon の取引も経費もありません。</p>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
            <Tile label="出荷台数" value={`${cur.units}台`}>
              <Change now={cur.units} prev={prev?.hasData ? prev.units : undefined} />
            </Tile>
            <Tile label="売上（税抜）" value={money(cur.revenue)}>
              <Change now={cur.revenue} prev={prev?.hasData ? prev.revenue : undefined} />
            </Tile>
            <Tile label="粗利（広告費の前）" value={money(cur.gross)} sub={cur.marginPct === null ? undefined : `粗利率 ${cur.marginPct}%`}>
              <Change now={cur.gross} prev={prev?.hasData ? prev.gross : undefined} />
            </Tile>
            <Tile label="広告費" value={money(cur.ads)} sub={cur.tacosPct === null ? undefined : `売上の ${cur.tacosPct}%`}>
              <Change now={cur.ads} prev={prev?.hasData ? prev.ads : undefined} costLike />
            </Tile>
            <Tile label="貢献利益" value={money(cur.contribution)}>
              <Change now={cur.contribution} prev={prev?.hasData ? prev.contribution : undefined} />
            </Tile>
            <Tile
              label="事業全体の利益"
              value={money(biz.businessProfit)}
              sub={`経費 ${money(biz.expenseTotal)}${biz.partSales.revenue > 0 ? `・部品の販売 ${money(biz.partSales.profit)}` : ""}`}
            >
              <Change now={biz.businessProfit} prev={prevActive ? prevBiz.businessProfit : undefined} />
            </Tile>
          </div>

          {cur.missingUnits > 0 && (
            <p role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">
              原価を出せない機種・出品が {cur.missingUnits}台分（売上 {money(cur.missingRevenue)}）あり、粗利と貢献利益に入っていません。
              <Link href={`/finance/profit?month=${month}`} className="ml-1 font-bold underline">
                機種ごとの粗利
              </Link>
              で、単価の決まっていない部品や、機種に登録していない出品を確かめてください。
            </p>
          )}

          <Card title={`${monthLabel(month)}の内訳`} aside="売上から事業全体の利益まで">
            <dl className="grid max-w-xl grid-cols-[1fr_auto] gap-x-8 gap-y-1 px-5 py-4 text-sm tabular-nums">
              <dt>売上（割引・返金を引いた額）</dt>
              <dd className="text-right">{money(cur.revenue)}</dd>
              {cur.missingRevenue !== 0 && (
                <>
                  <dt className="text-stone-600">原価を出せない機種・出品の売上</dt>
                  <dd className="text-right text-stone-600">{money(-cur.missingRevenue)}</dd>
                </>
              )}
              <dt>Amazon・FBA の手数料</dt>
              <dd className="text-right">{money(-cur.fees)}</dd>
              <dt>部品の原価</dt>
              <dd className="text-right">{money(-cur.cost)}</dd>
              <dt className="border-t border-stone-300 pt-1 font-bold">粗利（広告費の前）</dt>
              <dd className="border-t border-stone-300 pt-1 text-right font-bold">{money(cur.gross)}</dd>
              <dt>広告費</dt>
              <dd className="text-right">{money(-cur.ads)}</dd>
              <dt>その他の Amazon の費用（在庫保管手数料・月額登録料など）</dt>
              <dd className="text-right">{money(-cur.otherCosts)}</dd>
              <dt className="border-t border-stone-300 pt-1 font-bold">貢献利益</dt>
              <dd className={`border-t border-stone-300 pt-1 text-right font-bold ${cur.contribution < 0 ? "text-red-800" : ""}`}>
                {money(cur.contribution)}
              </dd>
              {biz.partSales.revenue > 0 && (
                <>
                  <dt>
                    部品の販売（取引先へ）の差
                    <span className="ml-1 text-stone-600">
                      売上 {money(biz.partSales.revenue)}・原価 {money(biz.partSales.cost)}
                    </span>
                  </dt>
                  <dd className="text-right">{money(biz.partSales.profit)}</dd>
                </>
              )}
              {biz.expenses.map((e) => (
                <div key={e.categoryId} className="contents">
                  <dt>経費：{e.category}</dt>
                  <dd className="text-right">{money(-e.amount)}</dd>
                </div>
              ))}
              {biz.expenses.length === 0 && (
                <>
                  <dt className="text-stone-600">経費</dt>
                  <dd className="text-right text-stone-600">¥0</dd>
                </>
              )}
              <dt className="border-t border-stone-300 pt-1 font-bold">事業全体の利益</dt>
              <dd className={`border-t border-stone-300 pt-1 text-right font-bold ${biz.businessProfit < 0 ? "text-red-800" : ""}`}>
                {money(biz.businessProfit)}
              </dd>
            </dl>
            <p className="px-5 pb-4 text-sm text-stone-600">
              原価は機種ごとの粗利と同じ出し方です（組み込んだ部品の記録 → 仕入れの平均 → 仮の単価）。経費は口座の明細に付けた区分と手入力の分を税抜にして数えます（
              <Link href={`/finance/expenses?month=${month}`} className="text-blue-800 underline">
                この月の経費
              </Link>
              ）。ACOS・ROAS とキャンペーン別の数字は、広告 API がつながったら足します。
            </p>
          </Card>
        </>
      )}

      {newestIdx !== undefined && (
        <Card title="月ごとの事業全体の利益" aside="棒を押すとその月を開きます">
          <div className="px-5 py-4">
            <MonthBarChart
              bars={chartBars}
              caption="直近12か月の事業全体の利益（貢献利益 ＋ 部品の販売の差 − 経費、税抜）。数字は下の表にもあります"
              latestLabel={money(business[newestIdx].businessProfit)}
            />
          </div>
        </Card>
      )}

      <Card title="月ごとの数字" aside="新しい順">
        <div className="overflow-x-auto px-5 py-4">
          <table className="w-full min-w-[64rem] text-sm tabular-nums">
            <thead>
              <tr className="border-b border-stone-300 text-left text-stone-600">
                <th className="py-1 pr-3 font-medium">月</th>
                <th className="py-1 pr-3 text-right font-medium">台数</th>
                <th className="py-1 pr-3 text-right font-medium">売上</th>
                <th className="py-1 pr-3 text-right font-medium">粗利</th>
                <th className="py-1 pr-3 text-right font-medium">粗利率</th>
                <th className="py-1 pr-3 text-right font-medium">広告費</th>
                <th className="py-1 pr-3 text-right font-medium">売上に対する広告費</th>
                <th className="py-1 pr-3 text-right font-medium">貢献利益</th>
                <th className="py-1 pr-3 text-right font-medium">経費</th>
                <th className="py-1 text-right font-medium">事業全体の利益</th>
              </tr>
            </thead>
            <tbody>
              {all.map((s, k) => (
                <tr
                  key={s.month}
                  className={`border-b border-stone-100 last:border-0 ${s.month === month ? "bg-blue-50" : ""}`}
                >
                  <td className="py-2 pr-3">
                    <Link href={`/sales?month=${s.month}`} className="text-blue-800 hover:underline">
                      {monthLabel(s.month)}
                    </Link>
                  </td>
                  {active(k) ? (
                    <>
                      <td className="py-2 pr-3 text-right">{s.units}台</td>
                      <td className="py-2 pr-3 text-right">{money(s.revenue)}</td>
                      <td className="py-2 pr-3 text-right">
                        {money(s.gross)}
                        {s.missingUnits > 0 && <span className="text-xs text-amber-800">（一部除く）</span>}
                      </td>
                      <td className="py-2 pr-3 text-right">{s.marginPct === null ? "—" : `${s.marginPct}%`}</td>
                      <td className="py-2 pr-3 text-right">{money(s.ads)}</td>
                      <td className="py-2 pr-3 text-right">{s.tacosPct === null ? "—" : `${s.tacosPct}%`}</td>
                      <td className={`py-2 pr-3 text-right ${s.contribution < 0 ? "text-red-800" : ""}`}>{money(s.contribution)}</td>
                      <td className="py-2 pr-3 text-right">{money(business[k].expenseTotal)}</td>
                      <td className={`py-2 text-right font-bold ${business[k].businessProfit < 0 ? "text-red-800" : ""}`}>
                        {money(business[k].businessProfit)}
                      </td>
                    </>
                  ) : (
                    <td colSpan={9} className="py-2 text-stone-500">
                      取引・経費なし
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
