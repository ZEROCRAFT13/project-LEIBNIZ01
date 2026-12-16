import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { MonthBarChart } from "@/components/month-bar-chart";
import { Card, Loading } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { ymdHm } from "@/lib/format";
import { changePct, type MonthSummary } from "@/lib/sales-summary-calc";
import { getBusinessSummary, getSalesSummary, latestPostedAt, summaryMonths } from "@/lib/sales-summary";
import { adRatios, breakevenAcosPct } from "@/lib/amazon-ads/calc";
import { AD_PRODUCT_LABEL, campaignStateLabel } from "@/lib/amazon-ads/calc";
import { adCampaignsForMonth, adLatestDate, adMonths } from "@/lib/amazon-ads/summary";

export const metadata: Metadata = { title: "売上サマリー | ZERO-BIT" };

export default function SalesPage({ searchParams }: PageProps<"/sales">) {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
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
            <Tile
              label="PC の出荷台数"
              value={`${cur.byKind.pc.units}台`}
              sub={`平均 ${cur.byKind.pc.avgPrice === null ? "—" : money(cur.byKind.pc.avgPrice)}${cur.byKind.parts.units > 0 ? `・部品の出品 ${cur.byKind.parts.units}個` : ""}`}
            >
              <Change now={cur.byKind.pc.units} prev={prev?.hasData ? prev.byKind.pc.units : undefined} />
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

          <KindTable s={cur} />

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
              ）。広告費は Amazon の取引（請求）の額で、下の広告の実績（広告 API）とは計上の日がずれることがあります。
            </p>
          </Card>
        </>
      )}

      <AdsSection month={month} gross={cur?.gross ?? 0} revenue={(cur?.revenue ?? 0) - (cur?.missingRevenue ?? 0)} />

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
          <table className="w-full min-w-[70rem] text-sm tabular-nums">
            <thead>
              <tr className="border-b border-stone-300 text-left text-stone-600">
                <th className="py-1 pr-3 font-medium">月</th>
                <th className="py-1 pr-3 text-right font-medium">PC の台数</th>
                <th className="py-1 pr-3 text-right font-medium">PC の平均単価</th>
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
                      <td className="py-2 pr-3 text-right">
                        {s.byKind.pc.units}台
                        {s.byKind.parts.units > 0 && <span className="block text-xs text-stone-600">部品 {s.byKind.parts.units}個</span>}
                      </td>
                      <td className="py-2 pr-3 text-right">{s.byKind.pc.avgPrice === null ? "—" : money(s.byKind.pc.avgPrice)}</td>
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
                    <td colSpan={10} className="py-2 text-stone-500">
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

/** 広告の実績（Amazon 広告 API）：その月の合計と、キャンペーンごとの数字。損益分岐の ACOS は粗利率（広告費の前） */
async function AdsSection({ month, gross, revenue }: { month: string; gross: number; revenue: number }) {
  const [[m], campaigns, latest] = await Promise.all([adMonths([month]), adCampaignsForMonth(month), adLatestDate()]);
  if (!latest) {
    return (
      <Card title="広告の実績（SP・SB・SD）">
        <p className="px-5 py-4 text-sm text-stone-600">
          まだ広告 API の実績がありません。設定 →「
          <Link href="/settings/amazon-ads" className="text-blue-800 underline">
            Amazon 広告
          </Link>
          」でつなぐと、ACOS・ROAS とキャンペーンごとの数字が出ます。
        </p>
      </Card>
    );
  }
  const r = adRatios(m);
  const breakeven = breakevenAcosPct(gross, revenue);
  const pctText = (v: number | null) => (v === null ? "—" : `${v}%`);
  return (
    <Card title={`広告の実績（スポンサープロダクト・${monthLabel(month)}）`} aside={`広告 API・${latest} の分まで`}>
      <div className="flex flex-col gap-4 px-5 py-4">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Tile label="広告費" value={money(m.cost)} sub={`クリック ${m.clicks.toLocaleString("ja-JP")}・1回 ${r.cpc === null ? "—" : money(r.cpc)}`} />
          <Tile label="広告経由の売上" value={money(m.sales)} sub={`注文 ${m.orders}件（クリックから14日）`} />
          <Tile
            label="ACOS"
            value={pctText(r.acosPct)}
            sub={breakeven === null ? "損益分岐は粗利が出てから" : `損益分岐 ${breakeven}%`}
          />
          <Tile label="ROAS" value={r.roas === null ? "—" : `${r.roas}倍`} sub={`表示 ${m.impressions.toLocaleString("ja-JP")}・CTR ${pctText(r.ctrPct)}`} />
        </div>
        {breakeven !== null && r.acosPct !== null && r.acosPct > breakeven && (
          <p role="alert" className="rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-950">
            ACOS（{r.acosPct}%）が損益分岐（{breakeven}%）を超えています。広告経由の注文は、広告費の分だけ赤字です。
          </p>
        )}
        {campaigns.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[56rem] text-sm tabular-nums">
              <thead>
                <tr className="border-b border-stone-300 text-left text-stone-600">
                  <th className="py-1 pr-3 font-medium">キャンペーン</th>
                  <th className="py-1 pr-3 font-medium">種類</th>
                  <th className="py-1 pr-3 font-medium">機種</th>
                  <th className="py-1 pr-3 font-medium">状態</th>
                  <th className="py-1 pr-3 text-right font-medium">1日の予算</th>
                  <th className="py-1 pr-3 text-right font-medium">表示</th>
                  <th className="py-1 pr-3 text-right font-medium">クリック</th>
                  <th className="py-1 pr-3 text-right font-medium">広告費</th>
                  <th className="py-1 pr-3 text-right font-medium">売上</th>
                  <th className="py-1 pr-3 text-right font-medium">ACOS</th>
                  <th className="py-1 text-right font-medium">ROAS</th>
                </tr>
              </thead>
              <tbody>
                {campaigns.map((c) => (
                  <tr key={c.campaignId} className="border-b border-stone-100 last:border-0">
                    <td className="py-1 pr-3">{c.name}</td>
                    <td className="py-1 pr-3 font-mono text-xs">
                      {AD_PRODUCT_LABEL[c.adProduct]}
                      {c.targeting ? ` ${c.targeting === "auto" ? "オート" : "マニュアル"}` : ""}
                    </td>
                    <td className="py-1 pr-3 font-mono text-xs">{c.skus.join("・") || "—"}</td>
                    <td className="py-1 pr-3 text-stone-600">{campaignStateLabel(c.state)}</td>
                    <td className="py-1 pr-3 text-right">{c.dailyBudget === null ? "—" : money(c.dailyBudget)}</td>
                    <td className="py-1 pr-3 text-right">{c.impressions.toLocaleString("ja-JP")}</td>
                    <td className="py-1 pr-3 text-right">{c.clicks.toLocaleString("ja-JP")}</td>
                    <td className="py-1 pr-3 text-right">{money(c.cost)}</td>
                    <td className="py-1 pr-3 text-right">{money(c.sales)}</td>
                    <td className={`py-1 pr-3 text-right ${breakeven !== null && c.acosPct !== null && c.acosPct > breakeven ? "font-bold text-red-800" : ""}`}>
                      {pctText(c.acosPct)}
                    </td>
                    <td className="py-1 text-right">{c.roas === null ? "—" : `${c.roas}倍`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-stone-600">
          広告費・売上は広告 API の実績（日ごと、Amazon の表示のまま。売上は税込）。ACOS ＝ 広告費 ÷ 広告経由の売上、ROAS ＝ 広告経由の売上 ÷ 広告費。損益分岐の ACOS は、この月の粗利（広告費の前・税抜）÷ 税込の売上（原価を出せた機種）です。入札・予算の変更案は、あとで足します。
        </p>
      </div>
    </Card>
  );
}

/** PC・部品の出品・機種に登録していない出品ごとの台数・売上・平均単価・粗利（広告費の前） */
function KindTable({ s }: { s: MonthSummary }) {
  const rows = [
    { key: "pc", label: "PC", unit: "台", v: s.byKind.pc },
    { key: "parts", label: "部品の出品", unit: "個", v: s.byKind.parts },
    { key: "unregistered", label: "機種に登録していない出品", unit: "個", v: s.byKind.unregistered },
  ].filter((r) => r.key === "pc" || r.v.units > 0 || r.v.revenue !== 0);
  return (
    <Card title="PC と部品の出品" aside="広告費の前・税抜">
      <div className="overflow-x-auto px-5 py-4">
        <table className="w-full min-w-[40rem] text-sm tabular-nums">
          <thead>
            <tr className="border-b border-stone-300 text-left text-stone-600">
              <th className="py-1 pr-3 font-medium">種類</th>
              <th className="py-1 pr-3 text-right font-medium">台数・個数</th>
              <th className="py-1 pr-3 text-right font-medium">売上</th>
              <th className="py-1 pr-3 text-right font-medium">平均単価</th>
              <th className="py-1 pr-3 text-right font-medium">粗利</th>
              <th className="py-1 text-right font-medium">粗利率</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-stone-100 last:border-0">
                <td className="py-2 pr-3">{r.label}</td>
                <td className="py-2 pr-3 text-right">
                  {r.v.units}
                  {r.unit}
                </td>
                <td className="py-2 pr-3 text-right">{money(r.v.revenue)}</td>
                <td className="py-2 pr-3 text-right">{r.v.avgPrice === null ? "—" : money(r.v.avgPrice)}</td>
                <td className="py-2 pr-3 text-right">
                  {money(r.v.gross)}
                  {r.v.missingUnits > 0 && <span className="text-xs text-amber-800">（{r.v.missingUnits}{r.unit}は原価なし）</span>}
                </td>
                <td className="py-2 text-right">{r.v.marginPct === null ? "—" : `${r.v.marginPct}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-stone-600">
          平均単価 ＝ 売上 ÷ 台数（個数）。部品の出品はセットも1個と数えます。広告費は機種に割り振らないので、ここでは引いていません（貢献利益は上のとおり）。
        </p>
      </div>
    </Card>
  );
}
