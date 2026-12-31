import Link from "next/link";
import { Tag } from "@/components/ui";
import type { DraftRow } from "@/lib/amazon-ads/create";
import { MATCH_LABEL, SB_FORMAT_LABEL, SD_TACTIC_LABEL, SP_MATCH_LABEL, SP_SOURCE_LABEL, SP_TARGETING_NAME, refineParts, sdTargetKey, sdTargetText, spTargetKey } from "@/lib/amazon-ads/create-calc";
import { mainGroupListings } from "@/lib/amazon-ads/policy-calc";
import { DraftButtons } from "../forms";
import { yen } from "./yen";

/** 新しい広告（下書き） */
export function DraftsSection({ drafts }: { drafts: { open: DraftRow[] } }) {
  return (
    <section id="drafts" aria-labelledby="drafts-h" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="drafts-h" className="text-lg font-bold">
          新しい広告（下書き） {drafts.open.length}件
        </h2>
        <div className="flex flex-wrap gap-2">
          <Link href="/ads/focus" className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900 no-underline">
            自社商品・想定敵の広告を作る
          </Link>
          <Link href="/ads/new" className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900 no-underline">
            新しい広告を作る
          </Link>
        </div>
      </div>
      {drafts.open.length === 0 ? (
        <p className="text-sm text-stone-600">下書きはありません。</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {drafts.open.map((d) => (
            <li key={d.id} className="flex flex-col gap-2.5 rounded-lg border border-stone-300 bg-white px-5 py-4">
              <div className="flex flex-wrap items-center gap-2">
                <Tag tone={d.status === "failed" ? "red" : "amber"}>{d.status === "failed" ? "作るのに失敗" : "承認待ち"}</Tag>
                <span className="font-mono text-xs text-stone-600">
                  {d.adProduct === "sb" && d.sbFormat
                    ? SB_FORMAT_LABEL[d.sbFormat]
                    : d.adProduct === "sd" && d.tactic
                      ? `SD ${SD_TACTIC_LABEL[d.tactic]}`
                      : `SP ${d.targeting === "product" ? "商品ターゲティング" : SP_TARGETING_NAME[d.targeting]}`}
                </span>
                <span className="font-medium">{d.name}</span>
                {d.byAi && <Tag tone="blue">Claude の案</Tag>}
              </div>
              {d.byAi && (
                <div className="flex flex-col gap-1 rounded-md bg-[#f3f6fd] px-3 py-2 text-sm leading-6 text-stone-800">
                  {d.aiNote && <p>Claude の考え：{d.aiNote}</p>}
                  <p className="text-xs text-stone-600">
                    名前・キーワード・一致の種類は Claude の案です。入札と1日の予算は、Amazon のおすすめ入札と目標の ACOS からプログラムで計算しました。合わなければ破棄して、自分で作り直せます。
                  </p>
                </div>
              )}
              <div className="text-sm text-stone-700">
                {d.listings.length > 1 ? (
                  <details open={d.listings.length <= 10} className="inline">
                    <summary className="cursor-pointer">
                      出品 {d.listings.length}つ（作成済み {d.listings.filter((l) => l.adId).length}つ）
                    </summary>
                    {d.listings.map((l, i) => (
                      <span key={l.sellerSku} className="font-mono text-xs">
                        {i > 0 && "、"}
                        {l.skuCode}（{l.asin}）{l.adId && <span className="text-green-800">作成済み</span>}
                      </span>
                    ))}
                  </details>
                ) : (
                  <>
                    機種 <span className="font-mono">{d.skuCode}</span>（{d.sellerSku}・{d.asin}）
                  </>
                )}
                ・1日の予算 {yen(d.dailyBudget)}・入札 {yen(d.defaultBid)}
              </div>
              {d.adProduct === "sb" && (
                <div className="text-sm text-stone-700">
                  ブランド {d.brandName}
                  {d.videoAssetId && (
                    <>
                      ・動画 <span className="font-mono text-xs" title={d.videoAssetId}>…{d.videoAssetId.slice(-8)}</span>
                    </>
                  )}
                  {d.headline && <>・見出し「{d.headline}」</>}
                  {d.sbAsins.length > 0 && (
                    <>
                      ・商品 <span className="font-mono text-xs">{d.sbAsins.join(" ")}</span>（行き先：{d.landingType === "STORE" ? "ストア" : "Amazon が作るページ"}）
                    </>
                  )}
                  {d.sbCards.length > 0 && <>・カード {d.sbCards.map((c) => c.headline).join("／")}</>}
                </div>
              )}
              {d.keywords.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-stone-700">キーワード {d.keywords.length}件</summary>
                  <ul className="mt-1 flex flex-col gap-0.5 pl-4 font-mono text-xs">
                    {d.keywords.map((k, i) => (
                      <li key={i}>
                        {k.keyword}・{MATCH_LABEL[k.matchType]}・{yen(k.bid ?? d.defaultBid)}
                        {d.keywordsDone.includes(`${k.matchType}:${k.keyword}`) && <span className="ml-1 text-green-800">作成済み</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {d.endsAt && (
                <p className="text-sm font-medium text-[#8a1c12]">
                  セール専用：{new Date(d.endsAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })} に Amazon が配信を止めます（予算は1日の上限の中から）
                </p>
              )}
              {d.extraGroups.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-stone-700">
                    広告グループ：主力（上のキーワード）＋スペック指名 {d.extraGroups.length}つ（1日の予算はキャンペーンで共有）
                  </summary>
                  <ul className="mt-1 flex flex-col gap-1 pl-4 text-xs">
                    <li>
                      <span className="font-medium">主力の広告グループの出品</span>：
                      <span className="font-mono">{mainGroupListings(d.listings, d.extraGroups).map((l) => l.sellerSku).join("、") || "なし"}</span>
                    </li>
                    {d.extraGroups.map((g) => (
                      <li key={g.key}>
                        <span className="font-medium">{g.name}</span>（出品 {g.listingIds.length}件）：<span className="font-mono">{g.keywords.map((k) => k.keyword).join("、")}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {d.spTargets.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-stone-700">
                    狙う先 {d.spTargets.length}件（カテゴリ {d.spTargets.filter((t) => t.type === "category").length}・商品 {d.spTargets.filter((t) => t.type === "asin").length}）
                  </summary>
                  <ul className="mt-1 flex flex-col gap-0.5 pl-4 text-xs">
                    {d.spTargets.map((t) => (
                      <li key={spTargetKey(t)}>
                        <span className="mr-1 rounded bg-stone-200 px-1">{SP_SOURCE_LABEL[t.source]}</span>
                        {t.type === "asin" ? (
                          <>
                            <a href={`https://www.amazon.co.jp/dp/${t.id}`} target="_blank" rel="noreferrer" className="font-mono text-blue-800 hover:underline">
                              {t.id}
                            </a>
                            ・{SP_MATCH_LABEL[t.matchType]}
                          </>
                        ) : (
                          <>
                            カテゴリ {t.label || t.id}
                            {t.refine && `（${refineParts(t.refine).join("・")}）`}
                          </>
                        )}
                        ・{yen(t.bid ?? d.defaultBid)}
                        {t.type === "asin" && t.label && <span className="ml-1 text-stone-500">{t.label}</span>}
                        {d.targetsDone.includes(spTargetKey(t)) && <span className="ml-1 text-green-800">作成済み</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {d.sdTargets.length > 0 && (
                <ul className="flex flex-col gap-0.5 pl-4 text-sm text-stone-700">
                  {d.sdTargets.map((t) => (
                    <li key={sdTargetKey(t)}>
                      {sdTargetText(t)}
                      {d.targetsDone.includes(sdTargetKey(t)) && <span className="ml-1 text-xs text-green-800">作成済み</span>}
                    </li>
                  ))}
                </ul>
              )}
              {d.error && <p className="text-sm text-[#8a1c12]">前回のエラー：{d.error}</p>}
              <DraftButtons id={d.id} label={d.name} retry={d.status === "failed"} canDiscard={d.status === "draft" || d.campaignId === null} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
