import type { Metadata } from "next";
import { customerBrandName } from "@/lib/brand";
import { OrderPageView } from "./view";

// お客様が、注文確定メールのリンクから開くページ（ログインなし。仕様書 F16）。中身は、鍵を確かめてから読む
export const metadata: Metadata = {
  title: "ご注文の進み具合",
  description: "ご注文の製作と発送の進み具合を確かめるページ",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function OrderPage() {
  return (
    <main className="mx-auto flex w-full max-w-md flex-1 flex-col gap-5 px-5 py-10">
      <p className="font-bold text-stone-600">{customerBrandName()}</p>
      <h1 className="text-2xl font-bold">ご注文の進み具合</h1>
      <OrderPageView />
    </main>
  );
}
