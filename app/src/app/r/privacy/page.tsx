import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { brandName } from "@/lib/brand";
import { getCompanyProfile } from "@/lib/company";
import { SESSION_DAYS } from "@/lib/pii/customer-login-calc";

// 製品登録で預かる個人情報の取り扱い（ログインなし。仕様書 F4・8章）。
// たたき台。製品登録の受付を始める前に、代表が文面を確かめる。預かるものや使いみちを増やしたら、ここも直す。
export const metadata: Metadata = { title: "個人情報の取り扱い", robots: { index: false, follow: false } };

const SECTIONS: { title: string; items: string[] }[] = [
  { title: "お預かりするもの", items: ["メールアドレス", "ご注文の番号と、ご登録の製品（管理番号・製品シリアル・機種）", "ご登録と、このページへのログインの日時"] },
  { title: "使いみち", items: ["ご本人の確認", "製品登録と、保証の期限の管理", "お問い合わせ・修理への対応と、そのご連絡"] },
  {
    title: "お約束すること",
    items: [
      "広告や販売促進のメールには使いません。",
      "法令にもとづく場合を除き、ご本人の同意なく第三者に渡しません。データの保管とメールの送信には、委託先として Google のクラウドサービスを使います。",
      "メールアドレスは暗号化して保管し、必要な期間が過ぎたら、消すか、どなたのものか分からない形にします。",
    ],
  },
  { title: "Cookie", items: [`ログインした状態を保つためだけに使います。${SESSION_DAYS}日で切れます。`] },
];

export default function PrivacyPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-6 px-5 py-10 leading-7">
      <p className="font-bold text-stone-600">{brandName()}</p>
      <h1 className="text-2xl font-bold">個人情報の取り扱い</h1>
      <p>製品登録のページでお預かりする個人情報を、次のとおり取り扱います。</p>
      {SECTIONS.map((s) => (
        <section key={s.title} className="flex flex-col gap-2">
          <h2 className="font-bold">{s.title}</h2>
          <ul className="list-disc pl-5 text-sm leading-7">
            {s.items.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </section>
      ))}
      <section className="flex flex-col gap-2">
        <h2 className="font-bold">内容の確認・訂正・削除と、お問い合わせ</h2>
        <Suspense fallback={<Loading />}>
          <Contact />
        </Suspense>
      </section>
    </main>
  );
}

async function Contact() {
  await connection(); // 開かれたときに読む（ビルドのときは DB がない）
  const c = await getCompanyProfile();
  return (
    <div className="flex flex-col gap-2 text-sm leading-7">
      <p>お預かりした情報の確認・訂正・削除・利用の停止は、ご本人からのお申し出で対応します。事業者の住所と代表者の氏名も、お尋ねがあれば遅れずにお答えします。</p>
      <p className="break-words">
        事業者：{c?.name ?? brandName()}
        <br />
        窓口：{c?.email ?? "ご購入になった店舗の窓口"}
      </p>
    </div>
  );
}
