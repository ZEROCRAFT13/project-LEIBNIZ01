import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Card, Loading } from "@/components/ui";
import { requireManager } from "@/lib/auth/session";
import { listMaterials } from "@/lib/listing/files";
import { autoCpuText, autoGpuText } from "@/lib/listing/imagegen-calc";
import { getPartImage } from "@/lib/listing/images";
import { getListingPartForEdit } from "@/lib/listing/part-models";
import { MaterialSelect } from "../../images/maker";
import { PartImageForm } from "../../images/text-forms";
import { PartModelsForm } from "../../forms";
import { PartCostForm } from "../../price-forms";

export const metadata: Metadata = { title: "出品用の部品 | 出品台帳 | ZERO-BIT" };

export default function ListingPartPage({ params }: PageProps<"/listing/parts/[id]">) {
  return (
    <main className="flex w-full max-w-4xl flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Link href="/listing" className="text-sm text-blue-800 hover:underline">
        ← 出品台帳
      </Link>
      <Suspense fallback={<Loading />}>
        <Part params={params} />
      </Suspense>
    </main>
  );
}

async function Part({ params }: { params: PageProps<"/listing/parts/[id]">["params"] }) {
  const [, { id }] = await Promise.all([requireManager("/listing"), params]);
  const n = Number(id);
  if (!Number.isSafeInteger(n) || n <= 0) notFound();
  const [p, materials, img] = await Promise.all([getListingPartForEdit(n), listMaterials(), getPartImage(n)]);
  if (!p) notFound();
  const withPhoto = ["case", "cpu", "gpu"].includes(p.partCategory);
  return (
    <>
      <h1 className="text-2xl font-bold">
        {p.name} <span className="text-base font-normal text-stone-500">（{p.categoryName}）</span>
      </h1>
      <Card title="見込みの仕入単価">
        <div className="flex flex-col gap-2 px-5 py-4">
          <p className="text-sm text-stone-700">売価の計算に使う見込みの単価です（価格の変動を見込んで、実際の仕入れより高めに置く）。実績との差は月に1回見ます。</p>
          <PartCostForm partId={p.id} cost={p.estCost} />
        </div>
      </Card>
      {withPhoto && (
        <Card title="商品画像の写真">
          <div className="flex flex-col gap-2 px-5 py-4">
            <p className="text-sm text-stone-700">
              {p.partCategory === "case" ? "メインとヒーローの画像" : p.partCategory === "cpu" ? "CPU 紹介の画像" : "グラボ紹介の画像"}に使う写真です。
              <Link href="/listing/media" className="text-blue-800 hover:underline">素材</Link>に上げた写真から選びます。
            </p>
            <MaterialSelect mode={{ type: "part" }} id={p.id} current={p.photo} options={materials.filter((m) => m.kind !== "logo").map((m) => ({ name: m.name, label: m.label }))} />
          </div>
        </Card>
      )}
      {img?.input && (
        <Card title="商品画像の文言">
          <div className="flex flex-col gap-3 px-5 py-4">
            <p className="text-sm text-stone-700">
              {p.partCategory === "case"
                ? "メイン画像（白背景）でのケースの大きさです。"
                : p.partCategory === "cpu"
                  ? "CPU 紹介の画像に入る文言です。空の欄は部品の名前から自動で入れます。"
                  : "グラボ紹介の画像に入る文言と fps です。空の欄は部品の名前から自動で入れます。"}
              この部品を使うシリーズの画像は、保存すると作り直す画像になります。
            </p>
            <PartImageForm
              partId={p.id}
              initial={img.input}
              games={img.games}
              cpuSpecs={img.cpuSpecs}
              auto={p.partCategory === "cpu" ? autoCpuText(p.name) : p.partCategory === "gpu" ? autoGpuText(p.name) : {}}
            />
          </div>
        </Card>
      )}
      <Card title="組立で使ってよい型番">
        <div className="flex flex-col gap-3 px-5 py-4">
          <p className="text-sm leading-6 text-stone-700">
            この部品を使う機種の構成表に、ここで選んだ型番が「使ってよい型番」として入ります（メーカー違いを複数選べます）。
            「候補」は名前の型番から選んだものです。合っているか見てから選んでください。
          </p>
          <PartModelsForm partId={p.id} candidates={p.candidates} />
        </div>
      </Card>
    </>
  );
}
