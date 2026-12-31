import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { customerBrandName } from "@/lib/brand";
import { getCompanyProfile } from "@/lib/company";
import { privacyText } from "@/lib/customer-privacy";

// 製品登録で預かる個人情報の取り扱い（ログインなし。仕様書 F4・8章）。文面は lib/customer-privacy.ts
export const metadata: Metadata = { title: "個人情報の取り扱いについて", robots: { index: false, follow: false } };

export default function PrivacyPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 px-5 py-10 leading-7">
      <p className="font-bold text-stone-600">{customerBrandName()}</p>
      <h1 className="text-2xl font-bold">個人情報の取り扱いについて</h1>
      <Suspense fallback={<Loading />}>
        <Body />
      </Suspense>
    </main>
  );
}

async function Body() {
  await connection(); // 開かれたときに読む（ビルドのときは DB がない）
  const t = privacyText(customerBrandName(), await getCompanyProfile());
  if (!t) return <p>このページは準備中です。</p>;
  return (
    <>
      <p>{t.intro}</p>
      {t.sections.map((s) => (
        <section key={s.title} className="flex flex-col gap-2">
          <h2 className="font-bold">{s.title}</h2>
          {s.body.map((b) =>
            typeof b === "string" ? (
              <p key={b} className="break-words text-sm leading-7">
                {b}
              </p>
            ) : (
              <ul key={b[0]} className="list-disc pl-5 text-sm leading-7">
                {b.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            ),
          )}
        </section>
      ))}
    </>
  );
}
