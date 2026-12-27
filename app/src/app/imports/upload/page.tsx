import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { UploadImport } from "@/components/imports/upload-import";
import { Loading } from "@/components/ui";
import { requirePurchaser } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";

export const metadata: Metadata = { title: "書類から登録" };

export default function UploadImportPage() {
  return (
    <main className="flex w-full max-w-5xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/imports" className="text-sm text-blue-800 hover:underline">
        ← 輸入
      </Link>
      <h1 className="text-2xl font-bold">輸入の書類から登録</h1>
      <Suspense fallback={<Loading />}>
        <Upload />
      </Suspense>
    </main>
  );
}

async function Upload() {
  await requirePurchaser("/imports/upload");
  return <UploadImport today={todayJst()} />;
}
