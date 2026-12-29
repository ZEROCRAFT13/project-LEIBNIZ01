import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { extensionLabel } from "@/lib/warranty-calc";
import { getWarrantySettings } from "@/lib/warranty-settings";
import { ExtensionForm, OpenDateForm } from "./form";

export const metadata: Metadata = { title: "保証" };

// 保証の設定（仕様書 F4）：製品登録で延びる長さ。標準とシリーズごと。

export default function WarrantySettingsPage() {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">保証</h1>
      <Suspense fallback={<Loading />}>
        <WarrantySettingsBody />
      </Suspense>
    </main>
  );
}

async function WarrantySettingsBody() {
  await requireManager("/settings/warranty");
  const s = await getWarrantySettings();
  return (
    <>
      <Card title="製品登録の受付">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm leading-7 text-stone-700">
            {s.openDate ? `${s.openDate} から受け付けています。` : "まだ受け付けていません。"}
            日を入れると、その日から、お客様がシールの QR のページで製品登録をできるようになります。登録の期限は発送日から1か月で、この日より前に発送した分は、この日から1か月まで受けます。空にして保存すると止まります。
          </p>
          <p className="text-sm leading-7 text-stone-700">
            始める前に、<Link href="/r/privacy" className="text-blue-800 hover:underline">個人情報の取り扱い</Link>の文面を確かめてください。
          </p>
          <OpenDateForm key={s.openDate} value={s.openDate} />
        </div>
      </Card>
      <Card title="製品登録で延びる長さ">
        <div className="flex flex-col gap-5 px-5 py-4">
          <p className="text-sm leading-7 text-stone-700">
            保証は、お客様への発送日から1年です。製品登録をすると、ここで決めた長さだけ延びます。変えた値は、これから登録する分に使います。登録済みのお客様の保証は変わりません。
          </p>
          <ExtensionForm seriesId={null} name="標準" value={s.standard} />
          <div className="flex flex-col gap-3 border-t border-stone-200 pt-4">
            <h2 className="font-bold">シリーズごと</h2>
            {s.series.length === 0 ? (
              <p className="text-sm text-stone-600">出品台帳にシリーズがありません。どの機種も標準を使います。</p>
            ) : (
              <>
                <p className="text-sm text-stone-600">空にすると標準を使います。</p>
                {s.series.map((x) => (
                  <ExtensionForm key={x.id} seriesId={x.id} name={x.name} value={x.extension} placeholder={`標準 ${extensionLabel(s.standard) ?? ""}`} />
                ))}
              </>
            )}
          </div>
        </div>
      </Card>
    </>
  );
}
