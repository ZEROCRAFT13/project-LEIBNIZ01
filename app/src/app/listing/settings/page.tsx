import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { getPricingSettings } from "@/lib/listing/pricing";
import { suggestPrice } from "@/lib/listing/pricing-calc";
import { SettingsForm } from "../price-forms";

export const metadata: Metadata = { title: "売価の設定 | 出品台帳 | ZERO-BIT" };

export default function ListingSettingsPage() {
  return (
    <main className="flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/listing" className="text-sm text-blue-800 hover:underline">
        ← 出品台帳
      </Link>
      <h1 className="text-2xl font-bold">売価の設定</h1>
      <Suspense fallback={<Loading />}>
        <Settings />
      </Suspense>
    </main>
  );
}

async function Settings() {
  await requireManager("/listing/settings");
  const st = await getPricingSettings();
  const ex = suggestPrice(st, 150000);
  return (
    <Card title="税・手数料・共通コスト・利益率">
      <div className="flex flex-col gap-4 px-5 py-4">
        <p className="text-sm leading-6 text-stone-700">
          売価の提案と利益の計算に使います（台帳と同じ式）。課税事業者は、売価に含まれる消費税を預かり分として売上から除き、税抜で数えます。
          いまの設定では、見込み原価 150,000円の構成の提案の売価は {ex === null ? "—" : `${ex.toLocaleString("ja-JP")}円`} です。
          台帳のバックアップを取り込み直すと、ここも台帳の設定で上書きされます。
        </p>
        <SettingsForm initial={st} />
      </div>
    </Card>
  );
}
