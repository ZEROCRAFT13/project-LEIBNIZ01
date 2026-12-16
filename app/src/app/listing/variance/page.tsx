import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getVariance, getVarianceTrend } from "@/lib/listing/variance";
import { previousMonth } from "@/lib/listing/variance-calc";

export const metadata: Metadata = { title: "見込みと実績の差 | 出品台帳 | ZERO-BIT" };

// 見込みと実績の差（仕様書 F15 ⑥）。見込みは意図して高めに置いているので、差は警告にせず推移として見る

export default function VariancePage({ searchParams }: PageProps<"/listing/variance">) {
  return (
    <main className="flex w-full max-w-6xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/listing" className="text-sm text-blue-800 hover:underline">
        ← 出品台帳
      </Link>
      <h1 className="text-2xl font-bold">見込みと実績の差</h1>
      <Suspense fallback={<Loading />}>
        <Variance searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("ja-JP")}円`);
const pct = (x: number | null) => (x === null ? "—" : `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x * 100).toFixed(1)}%`);
const shift = (month: string, d: number) => {
  const [y, m] = month.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1 + d, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}`;
};

async function Variance({ searchParams }: { searchParams: PageProps<"/listing/variance">["searchParams"] }) {
  const [, sp] = await Promise.all([requireManager("/listing/variance"), searchParams]);
  const month = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : previousMonth(new Date());
  const [v, trend] = await Promise.all([getVariance(month), getVarianceTrend()]);
  if (!v) return <p className="text-sm text-stone-600">月の指定が正しくありません。</p>;
  const [y, m] = month.split("-").map(Number);
  const maxAbs = Math.max(0.0001, ...trend.map((t) => Math.abs(t.pct ?? 0)));
  return (
    <>
      <div className="flex flex-wrap items-center gap-4 text-sm">
        <Link href={`/listing/variance?month=${shift(month, -1)}`} className="text-blue-800 hover:underline">
          ← 前の月
        </Link>
        <span className="text-lg font-bold">
          {y}年{m}月
        </span>
        <Link href={`/listing/variance?month=${shift(month, 1)}`} className="text-blue-800 hover:underline">
          次の月 →
        </Link>
      </div>
      <p className="text-sm leading-6 text-stone-700">
        組立が終わったときに固めた見込み原価（出品用の部品の見込みの仕入単価から。税抜）と、組み込んだ部品の実際の原価（税抜の本体 ＋ 振り分けた諸費用）を比べます。
        その月に出荷した（FBA への納品・自社出荷）PC が対象です。差 ＝ 実績 − 見込み（マイナスは見込みより安く仕入れられた分）。見込みは高めに置いているので、差は推移として見てください。
        {v.costIn === "in" && " 見込みの単価は税込で入れているので、税抜に直して比べています。"}
      </p>
      <Card title="機種ごと" aside={`${v.units}台`}>
        {v.rows.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">この月に出荷した、見込みを固めた PC はありません（見込みは、出品台帳から作った機種で、組立が終わったときに固めます）。</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-5 py-2 font-medium">機種</th>
                <th className="py-2 pr-3 text-right font-medium">台数</th>
                <th className="py-2 pr-3 text-right font-medium">見込み</th>
                <th className="py-2 pr-3 text-right font-medium">実績</th>
                <th className="py-2 pr-3 text-right font-medium">差</th>
                <th className="py-2 pr-5 text-right font-medium">差の割合</th>
              </tr>
            </thead>
            <tbody>
              {v.rows.map((r) => (
                <tr key={r.skuId} className="border-b border-stone-100">
                  <td className="px-5 py-1.5">
                    <span className="font-mono text-xs">{r.code}</span>
                    <span className="block text-xs text-stone-500">{r.name}</span>
                  </td>
                  <td className="py-1.5 pr-3 text-right font-mono">{r.units}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{yen(r.est)}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{yen(r.actual)}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{yen(r.diff)}</td>
                  <td className="py-1.5 pr-5 text-right font-mono">{pct(r.pct)}</td>
                </tr>
              ))}
              <tr className="font-bold">
                <td className="px-5 py-2">合計</td>
                <td className="py-2 pr-3 text-right font-mono">{v.units}</td>
                <td className="py-2 pr-3 text-right font-mono">{yen(v.total.est)}</td>
                <td className="py-2 pr-3 text-right font-mono">{yen(v.total.actual)}</td>
                <td className="py-2 pr-3 text-right font-mono">{yen(v.total.diff)}</td>
                <td className="py-2 pr-5 text-right font-mono">{pct(v.total.pct)}</td>
              </tr>
            </tbody>
          </table>
        )}
      </Card>
      <Card title="出品用の部品ごと（この月に入荷したもの）" aside={`${v.parts.length}種類`}>
        {v.parts.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">この月に入荷した、型番をひもづけた出品用の部品はありません。</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-5 py-2 font-medium">部品</th>
                <th className="py-2 pr-3 text-right font-medium">入荷した数</th>
                <th className="py-2 pr-3 text-right font-medium">見込み単価</th>
                <th className="py-2 pr-3 text-right font-medium">実績の平均単価</th>
                <th className="py-2 pr-3 text-right font-medium">差</th>
                <th className="py-2 pr-5 text-right font-medium">差の割合</th>
              </tr>
            </thead>
            <tbody>
              {v.parts.map((p) => (
                <tr key={p.id} className="border-b border-stone-100 last:border-0">
                  <td className="px-5 py-1.5">
                    <Link href={`/listing/parts/${p.id}`} className="text-blue-800 hover:underline">
                      {p.name}
                    </Link>
                    <span className="ml-2 text-xs text-stone-500">{p.category}</span>
                  </td>
                  <td className="py-1.5 pr-3 text-right font-mono">{p.count}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{yen(p.estUnitEx)}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{yen(p.avgActual)}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{yen(p.diff)}</td>
                  <td className="py-1.5 pr-5 text-right font-mono">{pct(p.pct)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Card title="直近12か月の推移（出荷した PC の合計）">
        <table className="w-full text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="px-5 py-2 font-medium">月</th>
              <th className="py-2 pr-3 text-right font-medium">台数</th>
              <th className="py-2 pr-3 text-right font-medium">見込み</th>
              <th className="py-2 pr-3 text-right font-medium">実績</th>
              <th className="py-2 pr-3 text-right font-medium">差</th>
              <th className="w-56 py-2 pr-5 font-medium">差の割合</th>
            </tr>
          </thead>
          <tbody>
            {trend.map((t) => (
              <tr key={t.month} className={`border-b border-stone-100 last:border-0 ${t.month === month ? "bg-blue-50" : ""}`}>
                <td className="px-5 py-1.5">
                  <Link href={`/listing/variance?month=${t.month}`} className="font-mono text-xs text-blue-800 hover:underline">
                    {t.month}
                  </Link>
                </td>
                <td className="py-1.5 pr-3 text-right font-mono">{t.units}</td>
                <td className="py-1.5 pr-3 text-right font-mono">{t.units ? yen(t.est) : "—"}</td>
                <td className="py-1.5 pr-3 text-right font-mono">{t.units ? yen(t.actual) : "—"}</td>
                <td className="py-1.5 pr-3 text-right font-mono">{t.units ? yen(t.diff) : "—"}</td>
                <td className="py-1.5 pr-5">
                  {t.units > 0 && t.pct !== null && (
                    <span className="flex items-center gap-2">
                      <span className="relative h-3 w-32 rounded-sm bg-stone-100">
                        <span
                          className={`absolute top-0 h-3 rounded-sm ${t.pct < 0 ? "right-1/2 bg-[#2d6a4f]" : "left-1/2 bg-[#b45309]"}`}
                          style={{ width: `${(Math.abs(t.pct) / maxAbs) * 50}%` }}
                        />
                        <span className="absolute left-1/2 top-0 h-3 w-px bg-stone-400" />
                      </span>
                      <span className="font-mono text-xs">{pct(t.pct)}</span>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
