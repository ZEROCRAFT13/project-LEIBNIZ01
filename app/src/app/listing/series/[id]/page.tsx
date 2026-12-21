import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getSeriesDetail } from "@/lib/listing/ledger";
import { getEditData } from "@/lib/listing/edit";
import { getSeriesPricing } from "@/lib/listing/pricing";
import { FillSuggestedButton } from "../../price-forms";
import { ChildGrid } from "./child-grid";

export const metadata: Metadata = { title: "シリーズ | 出品台帳" };

export default function SeriesPage({ params }: PageProps<"/listing/series/[id]">) {
  return (
    <main className="flex w-full max-w-[1900px] flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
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
  const [s, pricing, edit] = await Promise.all([getSeriesDetail(n), getSeriesPricing(n), getEditData(n)]);
  if (!s || !pricing || !edit) notFound();
  const kids = pricing.children;
  const enabled = kids.filter((c) => c.enabled);
  const errors = enabled.filter((c) => c.issues.some((i) => i.level === "error")).length;
  const warns = enabled.filter((c) => c.issues.some((i) => i.level === "warn")).length;
  const fillable = enabled.filter((c) => c.price === null && c.suggested !== null && !c.excluded).length;
  const st = pricing.settings;
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">
          {s.name}
          {s.code && <span className="ml-3 font-mono text-base font-normal text-stone-500">{s.code}</span>}
        </h1>
      </div>
      <Card title="シリーズの設定" aside="直すときは「シリーズの設定」のタブ">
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
            （販売手数料 {st.feeRate}%・目標 {st.targetMargin}%・下限 {st.minMargin}%）で計算します。売価は税込の円で、Enter か欄を離れると保存します。「利益・利益率」を押すと、利益率（5〜30%）を選んで売価を入れられます（見出しのボタンでまとめて。元に戻せます）。SKU・部品・原価の調整は表の中で直せます（Enter か欄を離れると保存）。左の印で行を選ぶと、まとめて操作できます。
          </p>
          <FillSuggestedButton seriesId={s.id} count={fillable} />
        </div>
        <div className="pt-3">
          <ChildGrid seriesId={s.id} targetPct={st.targetMargin} kids={kids} axes={edit.axes} partsByCat={edit.partsByCat} sel={edit.sel} />
        </div>
      </Card>
    </>
  );
}
