import type { Metadata } from "next";
import { Suspense } from "react";
import { SideNav } from "@/components/shell/side-nav";
// 文字（デザインと同じ IBM Plex。アプリに同梱し、使う文字の分だけ読み込まれる）
import "@fontsource/ibm-plex-sans-jp/400.css";
import "@fontsource/ibm-plex-sans-jp/500.css";
import "@fontsource/ibm-plex-sans-jp/700.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "./globals.css";
import { brandName } from "@/lib/brand";

export const metadata: Metadata = {
  // 各画面の題のうしろにブランドの名前を付ける（ビルドのときの ZB_BRAND_NAME）
  title: { template: `%s | ${brandName()}`, default: `${brandName()} 基幹システム` },
  description: "在庫・個体トレース・受信箱・会計をまとめる社内システム",
};

// 画面の枠：左に黒いメニュー（スマホでは上の帯）、右に各画面
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="ja" className="h-full antialiased">
      <body className="min-h-full bg-stone-100 text-stone-900">
        <div className="flex min-h-screen flex-col md:flex-row">
          <Suspense>
            <SideNav />
          </Suspense>
          <div className="flex min-w-0 flex-1 flex-col">{children}</div>
        </div>
      </body>
    </html>
  );
}
