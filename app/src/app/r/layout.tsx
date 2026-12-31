import type { Metadata } from "next";
import { customerBrandName } from "@/lib/brand";

// お客様が開くページ。ブラウザのタブにも、お客様に見せる名前を出す（社内の名前と説明を出さない）
export const metadata: Metadata = {
  title: { template: `%s | ${customerBrandName()}`, default: customerBrandName() },
  description: "製品登録と保証のページ",
  robots: { index: false, follow: false },
};

export default function CustomerLayout({ children }: LayoutProps<"/r">) {
  return children;
}
