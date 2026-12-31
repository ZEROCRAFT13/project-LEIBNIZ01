import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { listAdListings } from "@/lib/amazon-ads/create";
import { budgetCapStatus } from "@/lib/amazon-ads/cap";
import { LIMITS, MATCH_LABEL } from "@/lib/amazon-ads/create-calc";
import { defaultOwnKeywords } from "@/lib/amazon-ads/focus";
import { STANCE_LABEL } from "@/lib/amazon-ads/focus-calc";
import { listRivals } from "@/lib/amazon-ads/rivals";
import { requireAds } from "@/lib/auth/session";
import { query } from "@/lib/db";
import { AddRivalForm, FocusForm, RivalRow } from "./forms";

export const metadata: Metadata = { title: "自社商品と想定敵の広告" };

// 自社商品と想定敵の広告（仕様書 F14）。想定敵の登録と、下書きをまとめて作る。承認するまで Amazon には何も作らない。

export default function FocusPage() {
  return (
    <main className="flex w-full flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Suspense fallback={<Loading />}>
        <Focus />
      </Suspense>
    </main>
  );
}

const box = "flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-5 py-4";

async function Focus() {
  await requireAds("/ads/focus");
  const [all, cs, keywords, rivals, series] = await Promise.all([
    listAdListings(),
    budgetCapStatus(),
    defaultOwnKeywords(),
    listRivals(),
    query<{ key: string; name: string }>(`SELECT 'series:' || id AS key, name FROM core.listing_series ORDER BY name`),
  ]);
  const listings = all.filter((l) => l.role !== "none");
  const mains = listings.filter((l) => l.kind === "pc" && l.role === "main").slice(0, LIMITS.listingsMax).map((l) => String(l.id));
  const kwText = keywords.map((k) => `${k.keyword}, ${MATCH_LABEL[k.matchType]}`).join("\n");
  const open = (kind: string, more: [string, string][]) => `/ads/new?${new URLSearchParams([["kind", kind], ...more])}`;
  const picked = mains.map((id): [string, string] => ["listing", id]);
  const names = new Map(series.map((s) => [s.key, s.name]));
  return (
    <>
      <header className="flex flex-col gap-2">
        <p className="text-sm">
          <Link href="/ads">← 広告の運用</Link>
        </p>
        <h1 className="text-2xl font-bold">自社商品と想定敵の広告</h1>
        <p className="text-sm leading-7 text-stone-700">
          商品ページを狙う広告と、検索を狙う広告の下書きを2本まとめて作ります。「広告の運用」で「承認して作成」を押すまで、Amazon には何も作りません。
          {cs.cap !== null && `広告の1日の上限の残り：${Math.max(0, cs.cap - cs.used - cs.drafts).toLocaleString("ja-JP")}円。`}
        </p>
      </header>

      <section aria-labelledby="own-h" className={box}>
        <h2 id="own-h" className="text-lg font-bold">
          自社商品への広告
        </h2>
        <p className="text-sm leading-7 text-stone-700">
          選んだ出品の広告を、自社のすべての出品のページ（PC を選んだら PC だけ）と、自社の名前の検索に出します。初めは役割が「主力」の PC を選んでいます。広告がなくても買った人の分も成果に見えやすいので、入札と予算を上げる案は出しません。良し悪しはシリーズの TACoS で見てください。
        </p>
        <FocusForm purpose="own" listings={listings} initialPicks={mains} keywords={kwText} bid={30} />
      </section>

      <section aria-labelledby="rivals-h" className={box}>
        <h2 id="rivals-h" className="text-lg font-bold">
          想定敵の登録
        </h2>
        <p className="text-sm leading-7 text-stone-700">
          「当てる相手」は、商品なら商品ページを、ブランドなら名前の検索を狙います。「当てない相手」は狙う先の候補から外し、商品（ASIN）ならオートの広告での除外も案として出します。同じ相手を「すべて」とシリーズの両方に登録すると、シリーズの登録を使います。
        </p>
        <AddRivalForm series={series} />
        <div className="grid gap-4 md:grid-cols-2">
          {(["target", "avoid"] as const).map((s) => (
            <div key={s}>
              <h3 className="text-sm font-bold">{STANCE_LABEL[s]}</h3>
              <ul>
                {rivals.filter((r) => r.stance === s).map((r) => (
                  <RivalRow key={r.id} r={r} scopeName={r.scope === "all" ? "すべてのシリーズ" : (names.get(r.scope) ?? "なくなったシリーズ")} />
                ))}
              </ul>
              {rivals.every((r) => r.stance !== s) && <p className="text-sm text-stone-600">まだありません。</p>}
            </div>
          ))}
        </div>
      </section>

      <section aria-labelledby="rival-h" className={box}>
        <h2 id="rival-h" className="text-lg font-bold">
          想定敵への広告
        </h2>
        <p className="text-sm leading-7 text-stone-700">選んだ出品の広告を、「当てる相手」の商品ページと、ブランド名の検索に出します。商品名や画像に、ほかの会社の名前や比べる言葉を入れないでください（Amazon の決まりで止められます）。</p>
        <FocusForm purpose="rival" listings={listings} initialPicks={[]} bid={50} />
      </section>

      <section aria-labelledby="more-h" className={box}>
        <h2 id="more-h" className="text-lg font-bold">
          あわせて使う広告
        </h2>
        <p className="text-sm leading-7 text-stone-700">「新しい広告」が、種類と出品（主力の PC）などを入れた状態で開きます。中身を確かめて下書きを保存してください。</p>
        <ul className="flex flex-col gap-2 text-sm leading-7">
          <li>
            <Link href={open("T00030", picked)}>商品を見た人にもう一度出す（SD）</Link>：直近30日に自分の商品を見た人に出します。
          </li>
          <li>
            <Link href={open("product", picked)}>カテゴリを価格帯・評価で絞って狙う（SP）</Link>：「狙う先の候補を見る」でカテゴリを選び、価格と評価で絞ります。
          </li>
          <li>
            <Link href={open("sb_video", [["kw", kwText]])}>自社の名前の検索に動画を出す（SB）</Link>：動画は、先に Amazon の「クリエイティブアセット」に登録しておきます。
          </li>
        </ul>
      </section>
    </>
  );
}
