import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getSeriesDetail } from "@/lib/listing/ledger";
import { getSeriesPricing } from "@/lib/listing/pricing";
import { MarginAllMenu, MarginMenu } from "../../margin-menu";
import { AckButton, FillSuggestedButton, PriceCell } from "../../price-forms";

export const metadata: Metadata = { title: "シリーズ | 出品台帳" };

export default function SeriesPage({ params }: PageProps<"/listing/series/[id]">) {
  return (
    <main className="flex w-full max-w-[1900px] flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/listing" className="text-sm text-blue-800 hover:underline">
        ← 出品台帳
      </Link>
      <Suspense fallback={<Loading />}>
        <Series params={params} />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);

async function Series({ params }: { params: PageProps<"/listing/series/[id]">["params"] }) {
  const [, { id }] = await Promise.all([requireManager("/listing"), params]);
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) notFound();
  const [s, pricing] = await Promise.all([getSeriesDetail(n), getSeriesPricing(n)]);
  if (!s || !pricing) notFound();
  const kids = pricing.children;
  const enabled = kids.filter((c) => c.enabled);
  const errors = enabled.filter((c) => c.issues.some((i) => i.level === "error")).length;
  const warns = enabled.filter((c) => c.issues.some((i) => i.level === "warn")).length;
  const fillable = enabled.filter((c) => c.price === null && c.suggested !== null && !c.excluded).length;
  const st = pricing.settings;
  // まとめて変えるときの、利益率ごとの売価の幅（出品する・組み合わせ不可でない・単価がそろっている構成）
  const ranges = (enabled[0]?.options ?? kids[0]?.options ?? []).map((o) => {
    const ps = enabled.filter((c) => !c.excluded).map((c) => c.options.find((x) => x.pct === o.pct)?.price ?? null).filter((p): p is number => p !== null);
    return { pct: o.pct, lo: ps.length ? Math.min(...ps) : null, hi: ps.length ? Math.max(...ps) : null, count: ps.length };
  });
  // 右端に止める列（原価・売価・利益・状態）。部品の列だけ横に流す（前の出品台帳と同じ）。狭い画面では止めない
  const stk = "xl:sticky bg-white";
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          {s.name}
          {s.code && <span className="ml-3 font-mono text-base font-normal text-stone-500">{s.code}</span>}
        </h1>
        <span className="flex gap-4">
          <Link href={`/listing/series/${s.id}/texts`} className="text-sm text-blue-800 hover:underline">
            タイトル・SKU・説明文 →
          </Link>
          <Link href={`/listing/series/${s.id}/images`} className="text-sm text-blue-800 hover:underline">
            商品画像 →
          </Link>
        </span>
      </div>
      <Card title="シリーズの設定">
        <dl className="grid gap-x-6 gap-y-2 px-5 py-4 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-stone-600">親 SKU</dt>
          <dd className="font-mono text-xs">
            {s.parentSku || "—"} {s.parentLive && <Tag tone="green">登録済み</Tag>}
          </dd>
          <dt className="text-stone-600">商品タイプ・テーマ</dt>
          <dd>
            {s.productType || "—"} / {s.variationTheme || "—"}
          </dd>
          <dt className="text-stone-600">保証</dt>
          <dd>{s.warranty || "—"}</dd>
          <dt className="text-stone-600">タイトルの型</dt>
          <dd className="break-all font-mono text-xs">{s.titleTpl || "—"}</dd>
          <dt className="text-stone-600">SKU の型</dt>
          <dd className="break-all font-mono text-xs">{s.skuTpl || "—"}</dd>
          <dt className="text-stone-600">固定の部品</dt>
          <dd className="flex flex-col gap-0.5">
            {s.fixed.length === 0
              ? "—"
              : s.fixed.map((f) => (
                  <span key={f.slotKey}>
                    {f.category ?? f.slotKey}
                    {f.slotKey.includes("~") && f.slotKey.split("~")[1]}：{f.part}
                    {f.qty > 1 && ` ×${f.qty}`} <span className="font-mono text-xs text-stone-500">{yen(f.estCost)}</span>
                  </span>
                ))}
          </dd>
          <dt className="text-stone-600">ルール</dt>
          <dd>{s.rules} 件</dd>
        </dl>
      </Card>
      <Card title="子の構成と売価" aside={`${kids.length}件（出品する ${enabled.length}・直すもの ${errors}・注意 ${warns}）`}>
        <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4 text-sm">
          <p className="max-w-3xl leading-6 text-stone-700">
            見込み原価は、出品用の部品の見込みの仕入単価 × 数（固定の部品・ルールの加算を含む）。利益・利益率は
            <Link href="/listing/settings" className="text-blue-800 hover:underline">売価の設定</Link>
            （販売手数料 {st.feeRate}%・目標 {st.targetMargin}%・下限 {st.minMargin}%）で計算します。売価は税込の円で、Enter か欄を離れると保存します。「利益・利益率」を押すと、利益率（5〜30%）を選んで売価を入れられます（見出しのボタンでまとめて。元に戻せます）。
          </p>
          <FillSuggestedButton seriesId={s.id} count={fillable} />
        </div>
        <div className="overflow-x-auto pt-3">
          <table className="w-full min-w-[64rem] text-sm">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-5 py-2 font-medium">SKU</th>
                {pricing.axes.map((a) => (
                  <th key={a.id} className="py-2 pr-3 font-medium">
                    {a.name}
                  </th>
                ))}
                <th className={`${stk} z-10 w-28 min-w-28 py-2 pr-3 text-right font-medium xl:right-[29rem] xl:shadow-[-10px_0_8px_-8px_rgba(0,0,0,0.16)]`}>見込み原価</th>
                <th className={`${stk} z-10 w-40 min-w-40 py-2 pr-3 text-right font-medium xl:right-[19rem]`}>売価（税込）</th>
                <th className={`${stk} z-10 w-36 min-w-36 py-2 pr-3 text-right font-medium xl:right-40`}>
                  <MarginAllMenu seriesId={s.id} targetPct={st.targetMargin} ranges={ranges} />
                </th>
                <th className={`${stk} z-10 w-40 min-w-40 py-2 pr-5 font-medium xl:right-0`}>状態</th>
              </tr>
            </thead>
            <tbody>
              {kids.map((c) => (
                <tr key={c.id} className={`border-b border-stone-100 align-top last:border-0 ${c.enabled ? "" : "text-stone-400"}`}>
                  <td className="px-5 py-2 font-mono text-xs">
                    {c.sku || "（未設定）"}
                    {c.asin && <span className="block text-stone-500">{c.asin}</span>}
                  </td>
                  {pricing.axes.map((a) => {
                    const p = c.parts[a.id];
                    return (
                      <td key={a.id} className="py-2 pr-3 text-xs">
                        {p ? `${p.name}${p.qty > 1 ? ` ×${p.qty}` : ""}` : <span className="text-[#8a1c12]">未設定</span>}
                      </td>
                    );
                  })}
                  <td className={`${stk} whitespace-nowrap py-2 pr-3 text-right font-mono text-xs xl:right-[29rem] xl:shadow-[-10px_0_8px_-8px_rgba(0,0,0,0.16)]`}>
                    <details>
                      <summary className="cursor-pointer list-none">{yen(c.base)}</summary>
                      <div className="mt-1 flex flex-col items-end gap-0.5 text-[11px] text-stone-600">
                        {c.lines.map((l, i) => (
                          <span key={i}>
                            {l.label}
                            {l.name && `：${l.name}`}
                            {l.qty > 1 && ` ×${l.qty}`} {l.unit === null ? "単価なし" : yen(l.amount)}
                          </span>
                        ))}
                        <span>損益分岐 {c.ev.breakEven === null ? "—" : yen(c.ev.breakEven)}</span>
                      </div>
                    </details>
                  </td>
                  <td className={`${stk} py-2 pr-3 xl:right-[19rem]`}>{c.enabled ? <PriceCell childId={c.id} price={c.price} suggested={c.suggested} /> : <span className="block text-right font-mono text-xs">{yen(c.price)}</span>}</td>
                  <td className={`${stk} whitespace-nowrap py-2 pr-3 xl:right-40`}>
                    <MarginMenu
                      seriesId={s.id}
                      childId={c.id}
                      price={c.price}
                      profit={c.ev.profit}
                      margin={c.ev.margin}
                      targetPct={st.targetMargin}
                      options={c.options}
                      disabled={!c.enabled || c.excluded}
                    />
                  </td>
                  <td className={`${stk} py-2 pr-5 text-xs xl:right-0`}>
                    <span className="flex flex-wrap gap-1">
                      {c.live && <Tag tone="green">登録済み</Tag>}
                      {!c.enabled && <Tag>出品しない</Tag>}
                      {c.excluded && <Tag tone="amber">組み合わせ不可</Tag>}
                      {c.linkedCode && <Tag tone="blue">機種 {c.linkedCode}</Tag>}
                    </span>
                    {c.issues.map((i) => (
                      <span key={i.code + i.message} className={`mt-1 block ${i.level === "error" ? "text-[#8a1c12]" : "text-[#7a2e05]"}`}>
                        {i.message}
                        {(i.code === "loss" || i.code === "jump") && <AckButton childId={c.id} kind={i.code} />}
                      </span>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
