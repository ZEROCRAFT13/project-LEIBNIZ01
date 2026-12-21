import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getLedgerSummary } from "@/lib/listing/ledger";
import { PartsCategory } from "./editor";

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

async function Body() {
  await requireManager("/listing");
  const { categories } = await getLedgerSummary();
  const partCount = categories.reduce((t, k) => t + k.parts.length, 0);
  return (
    <>
      <Card title="出品用の部品（見込みの仕入単価）" aside={`${partCount}件`}>
        <p className="px-5 pt-4 text-sm leading-6 text-stone-700">名前・コード・見込みの仕入単価は、表の中で直せます（Enter か欄を離れると保存）。「使う」を外した部品は、新しい構成の候補に出ません。</p>
        <div className="grid gap-x-8 gap-y-6 px-5 py-4 xl:grid-cols-2">
          {categories.map((k) => (
            <PartsCategory key={k.key} k={k} />
          ))}
        </div>
      </Card>
    </>
  );
}
