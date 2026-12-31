import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireInbox } from "@/lib/auth/session";
import { getSignatures } from "@/lib/inbox-settings";
import { SignatureForm } from "./form";
import { customerBrandName } from "@/lib/brand";

export const metadata: Metadata = { title: "受信箱の設定" };

// 受信箱の設定（仕様書 F2）：返信の署名。送るときに本文の最後に付ける（もう付いていれば付けない）。

export default function InboxSettingsPage() {
  return (
    <main className="flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">受信箱</h1>
      <Suspense fallback={<Loading />}>
        <InboxSettings />
      </Suspense>
    </main>
  );
}

async function InboxSettings() {
  await requireInbox("/settings/inbox");
  const s = await getSignatures();
  return (
    <Card title="返信の署名" aside="送るときに本文の最後に付けます">
      <div className="flex flex-col gap-3 px-5 py-4">
        <p className="text-sm leading-7 text-stone-700">
          「承認して送る」を押したときに、本文の最後に付けます。本文の最後にもう同じ署名があれば、二重には付けません。空にすると付けません。
        </p>
        <SignatureForm gmail={s.gmail} amazon={s.amazon} brand={customerBrandName()} />
      </div>
    </Card>
  );
}
