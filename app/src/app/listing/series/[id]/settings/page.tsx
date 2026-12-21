import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { query } from "@/lib/db";
import { getEditData } from "@/lib/listing/edit";
import { AxesEditor, FixedEditor, RulesEditor, SeriesFieldsForm } from "./editors";

export const metadata: Metadata = { title: "シリーズの設定 | 出品台帳" };

export default function SeriesSettingsPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main className="flex w-full max-w-[1900px] flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Suspense fallback={<Loading />}>
        <Body params={params} />
      </Suspense>
    </main>
  );
}

async function Body({ params }: { params: Promise<{ id: string }> }) {
  const [, { id }] = await Promise.all([requireManager("/listing"), params]);
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) notFound();
  const [d, [k]] = await Promise.all([getEditData(n), query<{ n: number }>(`SELECT count(*)::int AS n FROM core.listing_children WHERE series_id = $1`, [n])]);
  if (!d) notFound();
  return (
    <>
      <h1 className="text-2xl font-bold">{d.series.name}：シリーズの設定</h1>
      <Card title="基本">
        <SeriesFieldsForm s={d.series} />
      </Card>
      <Card title="バリエーション項目" aside={`${d.axes.length}`}>
        <AxesEditor seriesId={d.series.id} axes={d.axes} categories={d.categories} hasChildren={k.n > 0} />
      </Card>
      <Card title="固定の部品">
        <FixedEditor d={d} />
      </Card>
      <Card title="ルール（組み合わせ不可・原価の加算・部品の差し替え）" aside={`${d.rules.length}件`}>
        <RulesEditor d={d} />
      </Card>
    </>
  );
}
