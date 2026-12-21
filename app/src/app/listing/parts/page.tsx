import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getLedgerSummary } from "@/lib/listing/ledger";

export const metadata: Metadata = { title: "パーツ原価 | 出品台帳" };

export default function Page() {
  return (
    <main className="flex w-full max-w-[1900px] flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <h1 className="text-2xl font-bold">パーツ原価</h1>
      <Suspense fallback={<Loading />}>
        <Body />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);

async function Body() {
  await requireManager("/listing");
  const { categories } = await getLedgerSummary();
  const partCount = categories.reduce((t, k) => t + k.parts.length, 0);
  return (
    <>
      <Card title="出品用の部品（見込みの仕入単価）" aside={`${partCount}件`}>
        {partCount === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <div className="grid gap-x-8 gap-y-5 px-5 py-4 md:grid-cols-2">
            {categories
              .filter((k) => k.parts.length > 0)
              .map((k) => (
                <div key={k.key} className="flex flex-col gap-1.5">
                  <h3 className="text-sm font-bold">
                    {k.name} <span className="font-normal text-stone-500">（{k.parts.length}）</span>
                  </h3>
                  <table className="w-full text-sm">
                    <tbody>
                      {k.parts.map((p) => (
                        <tr key={p.id} className={`border-b border-stone-100 last:border-0 ${p.active ? "" : "text-stone-400"}`}>
                          <td className="py-1 pr-2">
                            <Link href={`/listing/parts/${p.id}`} className="text-blue-800 hover:underline">
                              {p.name}
                            </Link>
                            {!p.active && <span className="ml-1 text-xs">（台帳にない）</span>}
                            <span className={`ml-2 text-xs ${p.models === 0 ? "text-[#7a2e05]" : "text-stone-500"}`}>{p.models === 0 ? "型番なし" : `型番 ${p.models}`}</span>
                          </td>
                          <td className="py-1 pr-2 font-mono text-xs text-stone-500">{p.code}</td>
                          <td className={`py-1 text-right font-mono text-xs ${p.estCost === null ? "text-[#8a1c12]" : ""}`}>{p.estCost === null ? "単価なし" : yen(p.estCost)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
          </div>
        )}
      </Card>
    </>
  );
}
