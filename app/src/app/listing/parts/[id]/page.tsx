import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getListingPartForEdit } from "@/lib/listing/part-models";
import { PartModelsForm } from "../../forms";

export const metadata: Metadata = { title: "出品用の部品 | 出品台帳 | ZERO-BIT" };

export default function ListingPartPage({ params }: PageProps<"/listing/parts/[id]">) {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/listing" className="text-sm text-blue-800 hover:underline">
        ← 出品台帳
      </Link>
      <Suspense fallback={<Loading />}>
        <Part params={params} />
      </Suspense>
    </main>
  );
}

async function Part({ params }: { params: PageProps<"/listing/parts/[id]">["params"] }) {
  const [, { id }] = await Promise.all([requireManager("/listing"), params]);
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) notFound();
  const p = await getListingPartForEdit(n);
  if (!p) notFound();
  return (
    <>
      <h1 className="text-2xl font-bold">
        {p.name} <span className="text-base font-normal text-stone-500">（{p.categoryName}）</span>
      </h1>
      <Card title="組立で使ってよい型番">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm leading-6 text-stone-700">
            この部品を使う機種の構成表に、ここで選んだ型番が「使ってよい型番」として入ります（メーカー違いを複数選べます）。
            「候補」は名前の型番から選んだものです。合っているか見てから選んでください。
            見込みの仕入単価：{p.estCost === null ? "なし" : `${p.estCost.toLocaleString("ja-JP")}円`}
          </p>
          <PartModelsForm partId={p.id} candidates={p.candidates} />
        </div>
      </Card>
    </>
  );
}
