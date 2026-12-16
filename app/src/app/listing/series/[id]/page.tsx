import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getSeriesDetail } from "@/lib/listing/ledger";

export const metadata: Metadata = { title: "シリーズ | 出品台帳 | ZERO-BIT" };

export default function SeriesPage({ params }: PageProps<"/listing/series/[id]">) {
  return (
    <main className="flex w-full max-w-7xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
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
  const s = await getSeriesDetail(n);
  if (!s) notFound();
  return (
    <>
      <h1 className="text-2xl font-bold">
        {s.name}
        {s.code && <span className="ml-3 font-mono text-base font-normal text-stone-500">{s.code}</span>}
      </h1>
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
      <Card title="子の構成" aside={`${s.children.length}件`}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-sm">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-5 py-2 font-medium">SKU</th>
                {s.axes.map((a) => (
                  <th key={a.id} className="py-2 pr-3 font-medium">
                    {a.name}
                  </th>
                ))}
                <th className="py-2 pr-3 text-right font-medium">売価</th>
                <th className="py-2 pr-5 font-medium">状態</th>
              </tr>
            </thead>
            <tbody>
              {s.children.map((c) => (
                <tr key={c.id} className={`border-b border-stone-100 last:border-0 ${c.enabled ? "" : "text-stone-400"}`}>
                  <td className="px-5 py-1.5 font-mono text-xs">
                    {c.sku || "（未設定）"}
                    {c.asin && <span className="block text-stone-500">{c.asin}</span>}
                  </td>
                  {s.axes.map((a) => {
                    const p = c.parts[a.id];
                    return (
                      <td key={a.id} className="py-1.5 pr-3 text-xs">
                        {p ? `${p.name}${p.qty > 1 ? ` ×${p.qty}` : ""}` : <span className="text-[#8a1c12]">未設定</span>}
                      </td>
                    );
                  })}
                  <td className="whitespace-nowrap py-1.5 pr-3 text-right font-mono text-xs">{yen(c.price)}</td>
                  <td className="py-1.5 pr-5">
                    <span className="flex flex-wrap gap-1">
                      {c.live && <Tag tone="green">登録済み</Tag>}
                      {!c.enabled && <Tag>出品しない</Tag>}
                      {c.linkedCode && <Tag tone="blue">機種 {c.linkedCode}</Tag>}
                    </span>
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
