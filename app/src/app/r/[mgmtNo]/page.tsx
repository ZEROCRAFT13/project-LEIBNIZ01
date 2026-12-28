import type { Metadata } from "next";
import { brandName } from "@/lib/brand";

// 本体のシールの QR から、お客様が開くページ（ログインなし）。製品登録ができるまでは「準備中」だけを出す。
// 番号が本物かどうかを外から試せないように、DB は見ず、どの番号でも同じものを出す。
export const metadata: Metadata = {
  title: "製品登録",
  description: "製品登録のページ",
  robots: { index: false, follow: false },
};

export default function ProductPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-5 py-12">
      <p className="font-bold text-stone-600">{brandName()}</p>
      <h1 className="text-2xl font-bold">製品登録のページは準備中です</h1>
      <p className="leading-7">
        お買い上げいただき、ありがとうございます。ただいま、このページで製品登録ができるように準備しています。
      </p>
      <p className="leading-7">
        QR コードのシールは、製品登録やお問い合わせのときに使います。はがさずに、そのままお使いください。
      </p>
      <p className="leading-7">製品についてのお問い合わせは、ご購入になった店舗の窓口へお願いいたします。</p>
    </main>
  );
}
