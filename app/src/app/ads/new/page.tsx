import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { listAdListings } from "@/lib/amazon-ads/create";
import { LIMITS } from "@/lib/amazon-ads/create-calc";
import { budgetCapStatus } from "@/lib/amazon-ads/cap";
import { requireAds } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import { NewCampaignForm } from "./form";

export const metadata: Metadata = { title: "新しい広告" };

// 新しい広告キャンペーンの下書き（仕様書 F14）。SP のオート・マニュアル、SD、SB（動画・コレクション・ストアスポットライト）。保存しても、承認するまで Amazon には何も作らない。

// 種類を選んで開けるもの（「自社商品と想定敵の広告」のリンクから）
const OPEN_KINDS = ["product", "T00030", "sb_video"] as const;

type Search = Promise<{ listing?: string | string[]; kw?: string; sale?: string; kind?: string }>;

export default function NewAdPage({ searchParams }: { searchParams: Search }) {
  return (
    <main className="flex w-full flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Suspense fallback={<Loading />}>
        <NewAd searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function NewAd({ searchParams }: { searchParams: Search }) {
  await requireAds("/ads/new");
  const [listings, cs, sp] = await Promise.all([listAdListings(), budgetCapStatus(), searchParams]);
  // 「マニュアルを作る」案から：出品（広告できるものだけ）とキーワード（1行に1つ、200行まで）を入れておく
  const known = new Set(listings.map((l) => String(l.id)));
  const ids = (Array.isArray(sp.listing) ? sp.listing : sp.listing ? [sp.listing] : []).filter((id) => known.has(id)).slice(0, LIMITS.listingsMax);
  const kw = typeof sp.kw === "string" ? sp.kw.slice(0, 20000).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 200).join("\n") : "";
  const initial = ids.length > 0 || kw !== "" ? { listingIds: ids, keywords: kw } : null;
  const kind = OPEN_KINDS.find((k) => k === sp.kind) ?? null;
  return (
    <>
      <header className="flex flex-col gap-2">
        <p className="text-sm">
          <Link href="/ads">← 広告の運用</Link>
        </p>
        <h1 className="text-2xl font-bold">新しい広告（SP・SD・SB）</h1>
        <p className="text-sm leading-7 text-stone-700">
          中身を入れて下書きを保存し、「広告の運用」の画面で「承認して作成」を押すと、Amazon にキャンペーン・広告グループ・広告と、キーワード（SP マニュアル・SB）・ターゲット（SD）を作ります。SB は動画・ブランド動画・コレクション・ストアスポットライトを作れます。
        </p>
      </header>
      {listings.length === 0 ? (
        <p role="status" className="rounded-md bg-[#fdebd9] px-4 py-3 text-sm text-[#7a2e05]">
          広告できる出品がありません。先に「設定 → Amazon の出品」で、読み込んだセラー SKU と ASIN を機種にひもづけてください。
        </p>
      ) : (
        <NewCampaignForm listings={listings} month={todayJst().slice(0, 7)} capRoom={cs.cap === null ? null : Math.max(0, cs.cap - cs.used - cs.drafts)} initial={initial} initialKind={kind} sale={sp.sale === "1"} />
      )}
    </>
  );
}
