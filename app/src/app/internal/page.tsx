import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AssetForm, InternalButton, IssueForm } from "@/components/internal/internal-forms";
import { Card, Loading, Tag } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { listExpenseCategories } from "@/lib/expenses";
import { todayJst, yen, ymd } from "@/lib/format";
import { listInternalAssets, listInternalParts, SPARE_STALE_DAYS, type InternalPartRow } from "@/lib/internal-parts";

export const metadata: Metadata = { title: "自社用の部品と機器 | ZERO-BIT" };

export default function InternalPage() {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">自社用の部品と機器</h1>
        <Link href="/internal/stocktake" className="flex h-11 items-center rounded-md border border-stone-400 px-4">
          棚卸（年1回）
        </Link>
      </div>
      <Suspense fallback={<Loading />}>
        <Internal />
      </Suspense>
    </main>
  );
}

function PartsTable({ parts, showWhere }: { parts: InternalPartRow[]; showWhere: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[44rem] text-sm">
        <thead>
          <tr className="border-b border-stone-300 text-left text-stone-600">
            <th className="py-1 pr-3 font-medium">部品</th>
            <th className="py-1 pr-3 font-medium">シリアル</th>
            {showWhere && <th className="py-1 pr-3 font-medium">置き場所</th>}
            <th className="py-1 pr-3 font-medium">用途</th>
            <th className="py-1 pr-3 font-medium">払い出し</th>
            <th className="py-1 pr-3 text-right font-medium">原価</th>
            <th className="py-1 font-medium" />
          </tr>
        </thead>
        <tbody>
          {parts.map((p) => (
            <tr key={p.id} className="border-b border-stone-100 last:border-0">
              <td className="py-2 pr-3">
                {p.name}
                {p.condition === "broken" && (
                  <span className="ml-2">
                    <Tag tone="red">故障</Tag>
                  </span>
                )}
                {p.assetId === null && p.idleDays >= SPARE_STALE_DAYS && (
                  <span className="ml-2">
                    <Tag tone="amber">{p.idleDays}日動いていない</Tag>
                  </span>
                )}
              </td>
              <td className="py-2 pr-3 font-mono">{p.serialNo ?? "—"}</td>
              {showWhere && <td className="py-2 pr-3">{p.location}</td>}
              <td className="py-2 pr-3">{p.purpose}</td>
              <td className="py-2 pr-3 whitespace-nowrap">{ymd(p.issuedOn)}</td>
              <td className="py-2 pr-3 text-right font-mono">{yen(p.cost)}</td>
              <td className="py-2 text-right">
                <Link href={`/internal/parts/${p.id}`} className="text-blue-800 underline">
                  開く
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

async function Internal() {
  await requireManager("/internal");
  const [assets, parts, categories] = await Promise.all([listInternalAssets(), listInternalParts(), listExpenseCategories()]);
  const activeAssets = assets.filter((a) => !a.retired).map((a) => ({ id: a.id, name: a.name }));
  const activeCats = categories.filter((c) => c.active).map((c) => ({ id: c.id, name: c.name }));
  const spare = parts.filter((p) => p.assetId === null);
  return (
    <>
      <p className="text-sm text-stone-700">
        仕入れ・入荷は販売用と同じです。自社で使う部品（サーバー・検証機など）は、ここで在庫から払い出します。払い出した部品は在庫の評価から外れ、払い出した月の経費（
        <Link href="/finance/expenses" className="text-blue-800 underline">
          経費
        </Link>
        ）に税抜の原価で入ります。どの機器に付いているか、予備がどこにあるかは、ここで見られます。
      </p>

      <Card title="払い出す">
        <div className="px-5 py-4">
          <IssueForm assets={activeAssets} categories={activeCats} defaultCategory={activeCats.find((c) => c.name === "消耗品費")?.id ?? null} today={todayJst()} />
        </div>
      </Card>

      <Card title="機器" aside="部品が付いていない機器は引退にできます">
        <div className="flex flex-col gap-4 px-5 py-4">
          {assets.length === 0 ? (
            <p className="text-sm text-stone-600">まだ機器がありません。</p>
          ) : (
            assets.map((a) => {
              const mine = parts.filter((p) => p.assetId === a.id);
              return (
                <section key={a.id} className={`flex flex-col gap-2 rounded-md border border-stone-200 p-3 ${a.retired ? "opacity-60" : ""}`}>
                  <div className="flex flex-wrap items-center gap-3">
                    <h3 className="font-bold">{a.name}</h3>
                    {a.retired && <Tag tone="gray">引退</Tag>}
                    <span className="text-sm text-stone-600">
                      {a.purpose}・{a.location}・部品 {a.parts}個（{yen(a.cost)}）
                    </span>
                    {!a.retired && a.parts === 0 && (
                      <span className="ml-auto">
                        <InternalButton id={a.id} op="retire" tone="link">
                          引退にする
                        </InternalButton>
                      </span>
                    )}
                  </div>
                  {mine.length > 0 && <PartsTable parts={mine} showWhere={false} />}
                </section>
              );
            })
          )}
          <AssetForm />
        </div>
      </Card>

      <Card title={`予備（${spare.length}個）`} aside="機器に付いていない自社用の部品">
        <div className="px-5 py-4">
          {spare.length === 0 ? <p className="text-sm text-stone-600">予備はありません。</p> : <PartsTable parts={spare} showWhere />}
        </div>
      </Card>
    </>
  );
}
