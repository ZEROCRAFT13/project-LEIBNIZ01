import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ImportForm } from "@/components/imports/import-forms";
import { Card, Loading } from "@/components/ui";
import { requirePurchaser } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import { listAgents } from "@/lib/imports";
import { listPartModels } from "@/lib/purchasing";

export const metadata: Metadata = { title: "買い付けを登録 | ZERO-BIT" };

export default function NewImportPage() {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/imports" className="text-sm text-blue-800 hover:underline">
        ← 輸入
      </Link>
      <h1 className="text-2xl font-bold">買い付けを登録</h1>
      <Suspense fallback={<Loading />}>
        <NewImport />
      </Suspense>
    </main>
  );
}

async function NewImport() {
  await requirePurchaser("/imports/new");
  const [agents, models] = await Promise.all([listAgents(), listPartModels()]);
  if (agents.length === 0) {
    return <p className="text-stone-700">輸入代行の仕入先がありません。設定 → 仕入先で、種類を「輸入代行」にして登録してください。</p>;
  }
  return (
    <Card>
      <div className="p-5">
        <ImportForm agents={agents} models={models.map((m) => ({ id: m.id, name: m.name, modelNo: m.modelNo }))} today={todayJst()} />
      </div>
    </Card>
  );
}
