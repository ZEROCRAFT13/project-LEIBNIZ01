import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { brandHasDefaultLogo } from "@/lib/brand";
import { getMediaPage, getSharedImageGen } from "@/lib/listing/images";
import { MaterialSelect, MaterialUpload } from "../images/maker";
import { SharedGenForm } from "../images/text-forms";

export const metadata: Metadata = { title: "素材と共通の文言 | 出品台帳" };

export default function MediaPage() {
  return (
    <main className="flex w-full max-w-[1900px] flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/listing" className="text-sm text-blue-800 hover:underline">
        ← 出品台帳
      </Link>
      <h1 className="text-2xl font-bold">素材と共通の文言</h1>
      <Suspense fallback={<Loading />}>
        <Media />
      </Suspense>
    </main>
  );
}

async function Media() {
  await requireManager("/listing/media");
  const [{ materials, logo }, shared] = await Promise.all([getMediaPage(), getSharedImageGen()]);
  const logos = materials.filter((m) => m.kind === "logo").map((m) => ({ name: m.name, label: m.label }));
  return (
    <>
      <Card title="素材を上げる">
        <div className="flex flex-col gap-3 px-5 py-4 text-sm">
          <p className="leading-6 text-stone-700">
            商品画像を作るための写真（ケース・CPU・グラボ）とロゴです。ログインした人だけが見られます（Amazon には出しません）。
            上げた写真は、出品用の部品の画面で選びます。台帳に読み込んだ写真は移せないので、もう一度上げてください。
          </p>
          <MaterialUpload />
        </div>
      </Card>
      <Card title="ロゴ">
        <div className="flex flex-col gap-3 px-5 py-4 text-sm">
          <div className="flex flex-col gap-1">
            <span className="text-stone-600">白い画像（ヒーロー）に置くロゴ</span>
            <MaterialSelect mode={{ type: "logo", which: "light" }} current={logo.light} options={logos} defaultLogo={brandHasDefaultLogo()} />
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-stone-600">黒い画像（CPU・グラボ紹介）に置くロゴ</span>
            <MaterialSelect mode={{ type: "logo", which: "dark" }} current={logo.dark} options={logos} defaultLogo={brandHasDefaultLogo()} />
          </div>
        </div>
      </Card>
      <Card title="画像の共通の文言">
        <div className="flex flex-col gap-3 px-5 py-4 text-sm">
          <p className="leading-6 text-stone-700">どのシリーズの画像にも同じものが入る文言です。変えると、その文言を使う画像はすべて作り直す画像になります。</p>
          <SharedGenForm initial={shared} />
        </div>
      </Card>
      <Card title="上げた素材" aside={`${materials.length}枚`}>
        {materials.length === 0 ? (
          <p className="px-5 py-4 text-sm text-stone-600">まだありません。</p>
        ) : (
          <ul className="grid grid-cols-2 gap-3 px-5 py-4 sm:grid-cols-4 lg:grid-cols-6">
            {materials.map((m) => (
              <li key={m.name} className="flex flex-col gap-1 text-xs">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/listing/files/${encodeURIComponent(m.name)}`} alt={m.label} className="aspect-square w-full rounded border border-stone-300 bg-white object-contain" />
                <span className="truncate" title={m.label}>
                  {m.label || m.name}
                </span>
                <span className="text-stone-500">
                  {m.kind === "logo" ? "ロゴ" : "写真"}・{Math.round(m.bytes / 1024).toLocaleString("ja-JP")}KB
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
