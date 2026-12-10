import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CompanyForm } from "@/components/settings/company-form";
import { Card, Loading } from "@/components/ui";
import { requireFinance } from "@/lib/auth/session";
import { getCompanyProfile } from "@/lib/company";

export const metadata: Metadata = { title: "自社の情報 | ZERO-BIT" };

export default function CompanyPage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-5 px-4 py-8 sm:px-6">
      <Link href="/settings" className="text-sm text-blue-800 hover:underline">
        ← 設定
      </Link>
      <h1 className="text-2xl font-bold">自社の情報</h1>
      <Suspense fallback={<Loading />}>
        <Company />
      </Suspense>
    </main>
  );
}

async function Company() {
  await requireFinance("/settings/company");
  const profile = await getCompanyProfile();
  return (
    <Card title="納品書・請求書に載せる情報" aside="変えた記録は残ります">
      <div className="px-5 py-4">
        <CompanyForm key={profile?.updatedAt.getTime() ?? 0} profile={profile} />
      </div>
    </Card>
  );
}
