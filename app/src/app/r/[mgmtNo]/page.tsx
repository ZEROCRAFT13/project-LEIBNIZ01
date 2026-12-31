import type { Metadata } from "next";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { customerBrandName } from "@/lib/brand";
import { registrationOpen } from "@/lib/registration";
import { oldLabelUnitId } from "@/lib/registration-requests";
import { ProductDetailView } from "./detail";

// 本体のシールの QR から、お客様が開くページ（ログインなし。仕様書 F4）。
// 管理番号だけなら製品シリアルの入力欄だけ、製品シリアルも合えば、機種名・搭載パーツ・保証の残り日数を出す。
export const metadata: Metadata = {
  title: "製品のページ",
  description: "搭載パーツと保証の期限を確かめるページ",
  robots: { index: false, follow: false },
};

export default function ProductPage({ params }: PageProps<"/r/[mgmtNo]">) {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-5 py-10">
      <p className="font-bold text-stone-600">{customerBrandName()}</p>
      <Suspense fallback={<Loading />}>
        <Product params={params} />
      </Suspense>
    </main>
  );
}

async function Product({ params }: { params: Promise<{ mgmtNo: string }> }) {
  const { mgmtNo } = await params;
  const [open, oldLabel] = await Promise.all([registrationOpen(), oldLabelUnitId(mgmtNo)]);
  return (
    <>
      <h1 className="text-2xl font-bold">製品のページ</h1>
      <ProductDetailView mgmtNo={mgmtNo} oldLabel={open && oldLabel !== null} />
      <p className="text-sm leading-7 text-stone-600">
        {!open && "製品登録は準備中です。"}QR コードのシールは、製品登録やお問い合わせのときに使います。はがさずに、そのままお使いください。
      </p>
      <p className="text-sm leading-7 text-stone-600">
        {open ? "お問い合わせは、このページからか、ご購入になった店舗の窓口へお願いいたします。" : "製品についてのお問い合わせは、ご購入になった店舗の窓口へお願いいたします。"}
      </p>
    </>
  );
}
