import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { brandHasDefaultLogo } from "@/lib/brand";
import { SLOTS } from "@/lib/listing/imagegen-calc";
import { getSeriesImages } from "@/lib/listing/images";
import { GenDefaultsButton, ImageMaker, ManualUpload } from "../../../images/maker";
import { SeriesGenForm } from "../../../images/text-forms";

export const metadata: Metadata = { title: "商品画像 | 出品台帳" };

export default function SeriesImagesPage({ params }: PageProps<"/listing/series/[id]/images">) {
  return (
    <main className="flex w-full max-w-[1900px] flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Suspense fallback={<Loading />}>
        <Images params={params} />
      </Suspense>
    </main>
  );
}

async function Images({ params }: { params: PageProps<"/listing/series/[id]/images">["params"] }) {
  const [, { id }] = await Promise.all([requireManager("/listing"), params]);
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) notFound();
  const s = await getSeriesImages(n);
  if (!s) notFound();
  return (
    <>
      <Link href={`/listing/series/${s.id}`} className="text-sm text-blue-800 hover:underline">
        ← {s.name}
      </Link>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">商品画像</h1>
        <Link href="/listing/media" className="text-sm text-blue-800 hover:underline">
          素材と共通の文言
        </Link>
      </div>
      <Card title="作る画像" aside={s.genOn ? `${s.items.length}枚（できている ${s.items.filter((i) => i.exists).length}）` : "設定なし"}>
        <div className="flex flex-col gap-4 px-5 py-4 text-sm">
          {!s.genOn ? (
            <>
              <p className="leading-6 text-stone-700">このシリーズには画像を作る設定がありません。台帳と同じ初期値（見出し・表の行）で作れます。</p>
              <GenDefaultsButton seriesId={s.id} />
            </>
          ) : (
            <>
              <p className="leading-6 text-stone-700">
                メイン・ヒーロー・CPU 紹介・グラボ紹介・スペック表を、台帳と同じ型で 1600×1600 の JPEG にします。描くのはこの画面（ブラウザ）で、できた画像は保存して
                Amazon が読める URL（/listing-images/…）にします。同じ内容の画像は1枚にまとめ、中身が変わると名前も変わります。
              </p>
              {s.lacks.length > 0 && (
                <div className="rounded-md border border-[#f1c9a5] bg-[#fdf3e9] px-4 py-3">
                  <p className="font-medium text-[#7a2e05]">入力が足りないので作れない画像</p>
                  <ul className="mt-1 list-disc pl-5 text-xs leading-5 text-[#7a2e05]">
                    {s.lacks.map((l) => (
                      <li key={l.label + l.need}>
                        {l.label}：{l.need}（{l.count}件{l.whos.length ? `。${l.whos.slice(0, 4).join("、")}` : ""}）
                      </li>
                    ))}
                  </ul>
                  <p className="mt-1 text-xs text-stone-600">写真は「素材」に上げてから、出品用の部品の画面で選んでください。</p>
                </div>
              )}
              <ImageMaker items={s.items} defaultLogo={brandHasDefaultLogo()} />
            </>
          )}
        </div>
      </Card>
      {s.genOn && (
        <Card title="画像の文言">
          <div className="px-5 py-4">
            <SeriesGenForm seriesId={s.id} initial={s.gen} tokens={s.tokens} />
            <p className="mt-4 text-xs leading-5 text-stone-600">
              ゲームの名前・CPU の仕様の見出しなど、どのシリーズでも同じ文言は<Link href="/listing/media" className="text-blue-800 hover:underline">素材と共通の文言</Link>で、
              CPU・グラボごとの文言（型番・見出し・fps）は出品用の部品の画面で直します。
            </p>
          </div>
        </Card>
      )}
      {s.manual.length > 0 && (
        <Card title="手で作った画像" aside={`${s.manual.length}枚（上げてある ${s.manual.filter((m) => m.exists).length}）`}>
          <div className="flex flex-col gap-3 px-5 py-4 text-sm">
            <p className="leading-6 text-stone-700">台帳の「画像」で割り当てた画像です。ファイル名を下の名前にそろえて、まとめて選んでください。</p>
            <ul className="flex flex-wrap gap-2 font-mono text-xs">
              {s.manual.map((m) => (
                <li key={m.name} className={`rounded px-2 py-0.5 ${m.exists ? "bg-[#dff0e3] text-[#1b5129]" : "bg-stone-200 text-stone-700"}`}>
                  {m.name}
                </li>
              ))}
            </ul>
            <ManualUpload names={s.manual.map((m) => m.name)} />
          </div>
        </Card>
      )}
      <Card title="構成ごとの画像" aside={`${s.children.length}件`}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-xs">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-5 py-2 font-medium">SKU</th>
                {SLOTS.map((sl) => (
                  <th key={sl} className="py-2 pr-2 font-medium">
                    {sl}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.children.map((c) => (
                <tr key={c.id} className="border-b border-stone-100 last:border-0">
                  <td className="px-5 py-1.5 font-mono">{c.sku || "（SKU なし）"}</td>
                  {SLOTS.map((sl) => {
                    const f = c.slots[sl];
                    return (
                      <td key={sl} className="py-1.5 pr-2">
                        {!f ? <span className="text-stone-300">—</span> : f.exists ? <span className="text-[#1b5129]" title={f.name}>あり</span> : <span className="text-[#8a1c12]" title={f.name}>まだ</span>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
