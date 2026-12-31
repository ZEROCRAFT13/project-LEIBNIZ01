import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CancelStock, StockForm } from "@/components/purchases/manual-stock";
import { Card, Loading, Tag } from "@/components/ui";
import { requirePurchaser } from "@/lib/auth/session";
import { yen, ymd, ymdHm } from "@/lib/format";
import { getStockModel, heldMonths, listManualStock, lookupModel, REASONS } from "@/lib/manual-stock";

export const metadata: Metadata = { title: "仕入れの記録なしで在庫に入れる" };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default function ManualStockPage({ searchParams }: { searchParams: Search }) {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/purchases" className="text-sm text-blue-800 hover:underline">
        ← 仕入れ・入荷
      </Link>
      <h1 className="text-2xl font-bold">仕入れの記録なしで在庫に入れる</h1>
      <Suspense fallback={<Loading />}>
        <ManualStock searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function ManualStock({ searchParams }: { searchParams: Search }) {
  await requirePurchaser("/purchases/stock");
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === "string" ? sp[k] : "");
  const found = await lookupModel(one("q"));
  const [model, entries, months] = await Promise.all([getStockModel(found.modelId ?? Number(one("model"))), listManualStock(), heldMonths()]);
  const jan = found.jan ?? one("jan");

  return (
    <>
      <p className="text-sm text-stone-700">
        古い手持ちの部品や、仕入れのメールが追えない部品を在庫に入れます。freee の仕入れには出ません。買った記録があるもの（実店舗のレシートなど）は、
        <Link href="/purchases/new" className="text-blue-800 underline">
          仕入れを登録
        </Link>
        してください。
      </p>
      <Card title="1. 型番を選ぶ">
        <div className="flex flex-col gap-3 px-5 py-4">
          <form key={`${one("q")}|${one("model")}`} className="flex flex-wrap items-end gap-2">
            {jan && <input type="hidden" name="jan" value={jan} />}
            <label className="flex min-w-56 flex-1 flex-col gap-1 text-sm font-medium">
              商品のバーコード（JAN）、または型番・名前の一部
              <input name="q" autoFocus={!model} autoComplete="off" className="h-12 rounded-md border border-stone-400 bg-white px-3" />
            </label>
            <button type="submit" className="h-12 rounded-md bg-stone-800 px-5 font-bold text-white">
              探す
            </button>
          </form>
          {found.message && (
            <p role="status" className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
              {found.message}
            </p>
          )}
          {jan && !model && <p className="text-sm text-stone-600">覚える JAN：{jan}</p>}
          <ul>
            {found.hits.map((h) => (
              <li key={h.id} className="border-b border-stone-100 last:border-0">
                <Link href={`/purchases/stock?model=${h.id}${jan ? `&jan=${encodeURIComponent(jan)}` : ""}`} className="block py-2.5 text-blue-800 hover:underline">
                  {h.name} <span className="font-mono text-sm text-stone-600">{h.maker} {h.modelNo}</span>
                </Link>
              </li>
            ))}
          </ul>
          <Link href="/settings/parts/new" className="self-start text-sm text-blue-800 underline">
            一覧にない型番を追加する
          </Link>
        </div>
      </Card>

      {model && (
        <Card title={`2. ${model.name}`} aside={`${model.maker} ${model.modelNo}・今の在庫 ${model.inStock}個`}>
          <div className="flex flex-col gap-4 px-5 py-4">
            {model.open.length > 0 && (
              <div className="rounded-md bg-amber-100 px-4 py-3 text-sm text-amber-950">
                <p className="font-bold">この型番には、まだ在庫に入れていない仕入れがあります。その部品なら、仕入れを開いて入荷してください（ここで入れると二重に数えます）。</p>
                <ul>
                  {model.open.map((p) => (
                    <li key={p.id}>
                      <Link href={`/purchases/${p.id}`} className="underline">
                        {ymd(p.orderedOn)} {p.supplier}（残り {p.remaining}個）
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <StockForm
              key={model.id}
              modelId={model.id}
              jan={jan}
              serialRequired={model.serialRequired}
              keepBox={model.keepBox}
              lastCost={model.lastCost}
              hasOpen={model.open.length > 0}
              reasons={Object.entries(REASONS)}
              months={months}
            />
          </div>
        </Card>
      )}

      <Card title="入れた記録" aside="新しい順に100件まで">
        {entries.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <ul className="px-5 py-2">
            {entries.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-stone-100 py-2 text-sm last:border-0">
                <span className="text-stone-600">{ymdHm(e.createdAt)}</span>
                <span className="font-medium">{e.name}</span>
                <span className="font-mono text-stone-600">{e.serialNo ?? e.modelNo}</span>
                <span>
                  {e.qty}個・1個 {yen(e.unitCost)}（{e.costSource === "manual" ? "手で入れた" : "直近の仕入れ"}）
                </span>
                <span className="text-stone-600">
                  {REASONS[e.reason]}・{e.createdBy}
                  {e.heldFrom && `・${e.heldFrom.slice(0, 7)} の末にあった`}
                  {e.note && `・${e.note}`}
                </span>
                <span className="ml-auto">{e.cancelled ? <Tag>取り消し</Tag> : <CancelStock id={e.id} />}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
