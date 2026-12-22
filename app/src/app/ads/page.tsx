import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, Tag } from "@/components/ui";
import { AD_PRODUCT_LABEL } from "@/lib/amazon-ads/calc";
import { proposalChangeText } from "@/lib/amazon-ads/proposal-calc";
import { getTargetRatioPct, listManualNeeded, listOpenProposals, listRecentDecisions, type ProposalRow } from "@/lib/amazon-ads/proposals";
import { listCampaigns, type CampaignRow } from "@/lib/amazon-ads/campaigns";
import { CampaignEditor, ReadUsageButton } from "./campaigns";
import { topSearchTerms } from "@/lib/amazon-ads/summary";
import { seriesSummary, type SeriesView } from "@/lib/amazon-ads/series";
import { getSeriesPolicies, listSkuRoles, partsViability, sellableBySeries, type SeriesPolicy, type SkuRoleRow } from "@/lib/amazon-ads/policy";
import type { Viability } from "@/lib/amazon-ads/policy-calc";
import { suggestRatio } from "@/lib/amazon-ads/policy-calc";
import { requiredClicks } from "@/lib/amazon-ads/judge-calc";
import { latestDiagnosis, type DiagnosisRow } from "@/lib/amazon-ads/diagnosis";
import { getAiOverall } from "@/lib/amazon-ads/ai-notes";
import { CLAUDE_MODEL } from "@/lib/ai/claude-calc";
import { requireAds } from "@/lib/auth/session";
import { countMySubscriptions, pushPublicKey } from "@/lib/push/push";
import { PushControl } from "./push";
import { budgetCapStatus, subcapStatus } from "@/lib/amazon-ads/cap";
import { componentTermCandidates } from "@/lib/amazon-ads/component-route";
import { relevanceApprovalWeeks } from "@/lib/amazon-ads/relevance";
import { AUTO_RULE, type RateWeek } from "@/lib/amazon-ads/relevance-calc";
import type { RouteCandidate } from "@/lib/amazon-ads/component-route-calc";
import { pacingView, type PacingView } from "@/lib/amazon-ads/pacing";
import { jstHourMinute, PERIOD_LABEL, periodOf } from "@/lib/amazon-ads/pacing-calc";
import { PacingStartForm, PacingStopButton } from "./pacing";
import { ymdHm } from "@/lib/format";
import { SubcapForm, CapForm, DecideButtons, DraftButtons, RatioForm, RegenerateButton, SaleButtons, SaleForm, SeriesPolicyForm, SkuRoleForm } from "./forms";
import { listSales, saleResult, type SaleRow } from "@/lib/amazon-ads/sale";
import { listDrafts } from "@/lib/amazon-ads/create";
import { MATCH_LABEL, SB_FORMAT_LABEL, SD_TACTIC_LABEL, SP_MATCH_LABEL, SP_SOURCE_LABEL, SP_TARGETING_NAME, sdTargetKey, sdTargetText, spTargetKey } from "@/lib/amazon-ads/create-calc";

export const metadata: Metadata = { title: "広告の運用" };

// 広告の変更案（仕様書 F14）。プログラムが決まりで作った案を、代表が1件ずつ承認して反映・見送りする。
// 承認するまで広告は何も変わらない（ルール4）。

export default function AdsPage() {
  return (
    <main className="flex w-full flex-1 flex-col gap-5 px-4 py-7 sm:px-8">
      <Suspense fallback={<Loading />}>
        <Ads />
      </Suspense>
    </main>
  );
}

const yen = (n: number | null) => (n === null ? "—" : `${n.toLocaleString("ja-JP")}円`);

function change(p: ProposalRow): string {
  return proposalChangeText(p);
}

const STATUS: Record<ProposalRow["status"], { label: string; tone: "blue" | "gray" | "red" | "amber" }> = {
  proposed: { label: "承認待ち", tone: "amber" },
  failed: { label: "反映に失敗", tone: "red" },
  applied: { label: "反映済み", tone: "blue" },
  rejected: { label: "見送り", tone: "gray" },
  expired: { label: "古くなった", tone: "gray" },
};

async function Ads() {
  const viewer = await requireAds("/ads");
  const [open, recent, ratio, terms, overall, drafts, cs] = await Promise.all([
    listOpenProposals(),
    listRecentDecisions(),
    getTargetRatioPct(),
    topSearchTerms(),
    getAiOverall(),
    listDrafts(),
    budgetCapStatus(),
  ]);
  const [pacing, campaigns, s30, s90] = await Promise.all([pacingView(), listCampaigns(), seriesSummary(30), seriesSummary(90)]);
  const [policies, roles, diagnosis, sales, subcaps, sellable] = await Promise.all([getSeriesPolicies(), listSkuRoles(), latestDiagnosis(), listSales(), subcapStatus(), sellableBySeries()]);
  const [componentTerms, manualNeeded, pushDevices, relevanceRate] = await Promise.all([
    componentTermCandidates(),
    listManualNeeded(),
    countMySubscriptions(viewer.user.id),
    relevanceApprovalWeeks(),
  ]);
  const viab = roles.some((r) => r.kind === "parts") ? await partsViability(ratio) : new Map<number, Viability>();
  const saleResults = new Map(await Promise.all(sales.filter((x) => x.status === "ended").slice(0, 5).map(async (x) => [x.id, await saleResult(x)] as const)));
  const saleBudget = open.filter((p) => p.kind === "budget" && p.status === "proposed" && p.reason.startsWith("セール「"));
  const nowHour = jstHourMinute(new Date()).hour;
  return (
    <>
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-bold">広告の運用</h1>
        <p className="text-sm leading-7 text-stone-700">
          実績と在庫から、プログラムが決まりで案を作ります（1日1回、広告の実績を読んだあと）。「承認して反映」を押すまで、広告は何も変わりません。予算・停止・再開はキャンペーンの実績と在庫から、入札・キーワードの追加と除外はキーワードと検索語句ごとの直近14日の実績（要るクリック数に届かなければ最長90日）から作ります。
        </p>
      </header>

      {saleBudget.length > 0 && (
        <section aria-label="セールの予算の承認待ち" className="rounded-lg border-2 border-red-700 bg-red-50 px-5 py-3 text-sm">
          <p className="font-bold text-red-800">【至急】セールの1日の予算の変更が承認待ちです（{saleBudget.length}本）</p>
          <p className="mt-1 text-stone-800">下の「承認待ちの案」で「承認して反映」を押すと変わります。押すまで予算は変わりません。</p>
        </section>
      )}
      <section aria-label="広告の1日の上限" className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-stone-300 bg-white px-5 py-4">
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-bold">広告の1日の上限（配信中のキャンペーンの予算の合計）</span>
          {cs.cap === null ? (
            <span className="text-[#7a2e05]">まだ決めていません。決めると、予算を上げる案・再開・新しい広告・自動運用が、この額を超えないようにします。</span>
          ) : (
            <span className="text-stone-700">
              上限 <span className="font-mono">{yen(cs.cap)}</span>・配信中の合計 <span className="font-mono">{yen(cs.used)}</span>・残り{" "}
              <span className={`font-mono ${cs.room !== null && cs.room < 0 ? "text-[#8a1c12]" : ""}`}>{yen(cs.room)}</span>
              {cs.drafts > 0 && <>（承認待ちの下書き {yen(cs.drafts)}）</>}
              {cs.room !== null && cs.room < 0 && "。上限を超えています（Amazon で直接変えた分など）。このシステムからは予算を上げません。"}
            </span>
          )}
          <span className="text-xs text-stone-600">決める・変えるのは代表だけです。自動の処理は変えられず、外せません。</span>
        </div>
        <div className="flex flex-col gap-2">
          <CapForm cap={cs.cap} />
          <p className="text-xs text-stone-600">内訳（片方がもう片方の予算を使い切らないように。決めていなければ全体の上限だけで止めます）</p>
          <SubcapForm grp="pc" label="PC" cap={subcaps.pc.cap} used={subcaps.pc.used} />
          <SubcapForm grp="parts" label="小物" cap={subcaps.parts.cap} used={subcaps.parts.used} />
        </div>
      </section>

      <CampaignsSection campaigns={campaigns} />

      <PacingSection v={pacing} capSet={cs.cap !== null} nowHour={nowHour} />

      <section className="flex flex-wrap items-start justify-between gap-4 rounded-lg border border-stone-300 bg-white px-5 py-4">
        <RatioForm pct={ratio} />
        <RegenerateButton />
      </section>

      {overall && (
        <section aria-labelledby="ai-h" className="flex flex-col gap-2 rounded-lg border border-dashed border-blue-800 bg-white px-5 py-4">
          <h2 id="ai-h" className="text-sm font-bold text-[#1a44b8]">
            Claude の気づき <span className="font-normal text-stone-600">（参考。数字の案はプログラムが出します・{CLAUDE_MODEL}・{ymdHm(new Date(overall.at))}）</span>
          </h2>
          <ul className="list-disc pl-5 text-sm leading-7 text-stone-800">
            {overall.items.map((t, i) => (
              <li key={i}>{t}</li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="open-h" className="flex flex-col gap-3">
        <h2 id="open-h" className="text-lg font-bold">
          承認待ち {open.filter((p) => p.status === "proposed").length}件
        </h2>
        {open.length === 0 ? (
          <p role="status" className="rounded-md bg-green-100 px-4 py-3 text-green-950">
            いま出ている案はありません。
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {open.map((p) => (
              <li key={p.id} className="flex flex-col gap-2.5 rounded-lg border border-stone-300 bg-white px-5 py-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Tag tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Tag>
                  <span className="font-mono text-xs text-stone-600">{AD_PRODUCT_LABEL[p.adProduct]}</span>
                  <span className="font-medium">{p.campaignName}</span>
                </div>
                <div className="text-base font-bold">{change(p)}</div>
                <p className="text-sm leading-7 text-stone-700">{p.reason}</p>
                {p.aiNote && (
                  <p className="rounded-md bg-[#eef2fd] px-3 py-2 text-sm leading-7 text-stone-800">
                    <span className="mr-1 text-xs font-bold text-[#1a44b8]">Claude の補足</span>
                    {p.aiNote}
                  </p>
                )}
                {p.error && <p className="text-sm text-[#8a1c12]">前回の反映のエラー：{p.error}</p>}
                <DecideButtons id={p.id} label={`${p.campaignName}：${change(p)}`} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section id="drafts" aria-labelledby="drafts-h" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="drafts-h" className="text-lg font-bold">
            新しい広告（下書き） {drafts.open.length}件
          </h2>
          <Link href="/ads/new" className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900 no-underline">
            新しい広告を作る
          </Link>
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
                    <>
                      出品 {d.listings.length}つ：
                      {d.listings.map((l, i) => (
                        <span key={l.sellerSku} className="font-mono text-xs">
                          {i > 0 && "、"}
                          {l.skuCode}（{l.asin}）{l.adId && <span className="text-green-800">作成済み</span>}
                        </span>
                      ))}
                    </>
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
                            <>カテゴリ {t.label || t.id}</>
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

      <section aria-labelledby="recent-h" className="flex flex-col gap-3">
        <h2 id="recent-h" className="text-lg font-bold">
          最近決まった案・変えたこと
        </h2>
        {recent.length === 0 ? (
          <p className="text-sm text-stone-600">まだありません。</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-left text-stone-600">
                <tr className="border-b border-stone-300">
                  <th className="px-4 py-2 font-medium">決めた日時</th>
                  <th className="px-4 py-2 font-medium">キャンペーン</th>
                  <th className="px-4 py-2 font-medium">変更</th>
                  <th className="px-4 py-2 font-medium">結果</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((p) => (
                  <tr key={p.id} className="border-b border-stone-200 last:border-b-0">
                    <td className="px-4 py-2 font-mono text-xs">{ymdHm(p.decidedAt ?? p.createdAt)}</td>
                    <td className="px-4 py-2">
                      <span className="font-mono text-xs text-stone-600">{AD_PRODUCT_LABEL[p.adProduct]}</span> {p.campaignName}
                    </td>
                    <td className="px-4 py-2">{change(p)}</td>
                    <td className="px-4 py-2">
                      <Tag tone={STATUS[p.status].tone}>{STATUS[p.status].label}</Tag>
                      {p.decidedBy && <span className="ml-2 text-xs text-stone-600">{p.decidedBy}</span>}
                      {p.origin === "manual" && <span className="ml-2 text-xs text-stone-600">（画面で直接）</span>}
                      {p.status === "failed" && p.error && <span className="block text-xs text-[#8a1c12]">{p.error}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <SeriesSection s30={s30} s90={s90} policies={policies} ratio={ratio} sellable={sellable} />
      <PushControl publicKey={pushPublicKey()} devices={pushDevices} />
      <SalesSection sales={sales} results={saleResults} campaigns={campaigns.filter((c) => c.adProduct === "sp" && c.state === "ENABLED").map((c) => ({ id: c.campaignId, name: c.name }))} />
      <DiagnosisSection d={diagnosis} />
      <RelevanceRateSection r={relevanceRate} />
      <RolesSection roles={roles} names={new Map(s90.rows.map((r) => [r.key, r.name]))} viab={viab} />
      <ManualNeededSection rows={manualNeeded} />
      <ComponentTermsSection rows={componentTerms} />

      <section aria-labelledby="terms-h" className="flex flex-col gap-3">
        <h2 id="terms-h" className="text-lg font-bold">
          検索語句（広告費の多い順）
          {terms.periodStart && (
            <span className="ml-2 text-sm font-normal text-stone-600">
              {terms.periodStart} 〜 {terms.periodEnd}
            </span>
          )}
        </h2>
        {terms.rows.length === 0 ? (
          <p className="text-sm text-stone-600">まだ読んでいません。広告の実績を読むついでに、1日1回読みます。</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
            <table className="w-full min-w-[52rem] text-sm tabular-nums">
              <thead className="text-left text-stone-600">
                <tr className="border-b border-stone-300">
                  <th className="px-4 py-2 font-medium">検索語句</th>
                  <th className="px-4 py-2 font-medium">キーワード・ターゲット</th>
                  <th className="px-4 py-2 font-medium">キャンペーン</th>
                  <th className="px-4 py-2 text-right font-medium">クリック</th>
                  <th className="px-4 py-2 text-right font-medium">広告費</th>
                  <th className="px-4 py-2 text-right font-medium">売上</th>
                  <th className="px-4 py-2 text-right font-medium">注文</th>
                  <th className="px-4 py-2 text-right font-medium">ACOS</th>
                </tr>
              </thead>
              <tbody>
                {terms.rows.map((t, i) => (
                  <tr key={i} className="border-b border-stone-200 last:border-b-0">
                    <td className="px-4 py-2 font-medium">{t.searchTerm}</td>
                    <td className="px-4 py-2 text-stone-700">
                      {t.targetText}
                      {t.matchType && <span className="ml-1 font-mono text-xs text-stone-500">{t.matchType}</span>}
                    </td>
                    <td className="px-4 py-2 text-stone-700">
                      <span className="font-mono text-xs text-stone-500">{AD_PRODUCT_LABEL[t.adProduct]}</span> {t.campaignName ?? "—"}
                    </td>
                    <td className="px-4 py-2 text-right">{t.clicks}</td>
                    <td className="px-4 py-2 text-right">{yen(t.cost)}</td>
                    <td className="px-4 py-2 text-right">{yen(t.sales)}</td>
                    <td className="px-4 py-2 text-right">{t.orders}</td>
                    <td className="px-4 py-2 text-right">{t.acosPct === null ? "—" : `${t.acosPct}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="text-sm">
        <Link href="/sales">売上・広告の実績を見る</Link>
      </p>
    </>
  );
}

const STATE_TAG: Record<string, { label: string; tone: "blue" | "gray" | "red" | "amber" }> = {
  ENABLED: { label: "配信中", tone: "blue" },
  PAUSED: { label: "一時停止", tone: "gray" },
};
const TARGETING_LABEL: Record<string, string> = { auto: "オート", manual: "マニュアル" };

/** キャンペーンの一覧（アーカイブしたものは出さない）。名前・1日の予算・停止・再開・削除を代表が直せる */
function CampaignsSection({ campaigns }: { campaigns: CampaignRow[] }) {
  const enabled = campaigns.filter((c) => c.state === "ENABLED").length;
  const live = campaigns.filter((c) => c.state === "ENABLED");
  const spentToday = live.reduce((a, c) => a + (c.todaySpend ?? 0), 0);
  const budgetToday = live.reduce((a, c) => a + (c.dailyBudget ?? 0), 0);
  const unread = live.filter((c) => c.todaySpend === null).length;
  const lastAt = live.reduce<Date | null>((a, c) => (c.usageAt && (!a || c.usageAt > a) ? c.usageAt : a), null);
  const hm = (d: Date) => d.toLocaleTimeString("ja-JP", { timeZone: "Asia/Tokyo", hour: "2-digit", minute: "2-digit" });
  return (
    <section aria-labelledby="campaigns-h" className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="campaigns-h" className="text-lg font-bold">
          キャンペーン
        </h2>
        <span className="text-sm text-stone-600">
          配信中 {enabled}件・一時停止 {campaigns.length - enabled}件
        </span>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-stone-50 px-3 py-2 text-sm">
        <span>
          今日の使った額（目安・配信中）：<span className="font-mono font-bold">{yen(spentToday)}</span>
          <span className="text-stone-600">
            {" "}
            / 予算の合計 <span className="font-mono">{yen(budgetToday)}</span>
            {lastAt && <>（{hm(lastAt)} 時点）</>}
            {unread > 0 && <>・今日まだ読めていない {unread}件</>}
          </span>
        </span>
        <ReadUsageButton />
      </div>
      <p className="text-xs leading-5 text-stone-600">
        今日の使った額は、Amazon の「予算の使い具合（%）」× 1日の予算で出した目安です（毎時と「今の使い具合を読む」で読みます。日本時間の0時からの分）。確定の広告費は、翌日以降の実績の読み込みでわかります。
        キャンペーンは Amazon の広告の写し（毎日の読み込みで更新）。「変える」で名前・1日の予算・一時停止・再開・削除ができます。押すとすぐ Amazon に反映し、「最近決まった案」に残ります。予算を上げる・再開するときは、広告の1日の上限を超えません。
      </p>
      {campaigns.length === 0 ? (
        <p className="text-sm text-stone-600">キャンペーンはまだありません。</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[60rem] text-sm">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="py-1.5 pr-3 font-medium">状態</th>
                <th className="py-1.5 pr-3 font-medium">キャンペーン</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">1日の予算</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">今日の使った額</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">7日の広告費</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">7日の売上</th>
                <th className="py-1.5 pr-3 text-right font-medium whitespace-nowrap">ACOS</th>
                <th className="py-1.5 font-medium">操作</th>
              </tr>
            </thead>
            <tbody>
              {campaigns.map((c) => {
                const tag = STATE_TAG[c.state] ?? { label: c.state || "不明", tone: "amber" as const };
                return (
                  <tr key={c.campaignId} className="border-b border-stone-100 align-top last:border-0">
                    <td className="py-2 pr-3 whitespace-nowrap">
                      <Tag tone={tag.tone}>{tag.label}</Tag>
                    </td>
                    <td className="min-w-[14rem] py-2 pr-3">
                      <span className="mr-1 font-mono text-xs text-stone-600">
                        {AD_PRODUCT_LABEL[c.adProduct]}
                        {c.adProduct === "sp" && c.targeting && TARGETING_LABEL[c.targeting] ? ` ${TARGETING_LABEL[c.targeting]}` : ""}
                      </span>
                      {c.name}
                      {c.paced && <span className="ml-2 rounded bg-blue-100 px-1.5 text-xs text-blue-900">時間帯の自動運用</span>}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{yen(c.dailyBudget)}</td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">
                      {c.todaySpend === null ? (
                        "—"
                      ) : (
                        <>
                          {yen(c.todaySpend)}
                          <span className="block text-xs text-stone-500">
                            {Math.round(c.todayUsagePct ?? 0)}%{c.usageAt && `・${hm(c.usageAt)}`}
                          </span>
                        </>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{yen(c.cost7)}</td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{yen(c.sales7)}</td>
                    <td className="py-2 pr-3 text-right font-mono whitespace-nowrap">{c.sales7 > 0 ? `${Math.round((c.cost7 / c.sales7) * 1000) / 10}%` : "—"}</td>
                    <td className="py-2">
                      <CampaignEditor c={c} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** 時間帯の自動運用（代表が承認したルールの範囲で、毎時入札を変える。CLAUDE.md ルール4の例外） */
function PacingSection({ v, capSet, nowHour }: { v: PacingView; capSet: boolean; nowHour: number }) {
  const hours = Array.from({ length: 24 }, (_, h) => h);
  return (
    <section aria-labelledby="pacing-h" className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="pacing-h" className="text-lg font-bold">
          時間帯の自動運用
        </h2>
        {v.rule ? <Tag tone="blue">自動運用中（{v.rule.campaignIds.length}件）</Tag> : <Tag tone="gray">自動運用：まだ始めていません</Tag>}
      </div>
      {v.rule ? (
        <>
          <p className="text-sm leading-7 text-stone-700">
            夜 {v.rule.peakStart}〜{v.rule.peakEnd}時は厚く、朝〜昼は控えめ、深夜は絞ります。入札は基本の入札の {v.rule.minPct}〜{v.rule.maxPct}%
            {v.rule.maxBid !== null && <>、1クリックの上限 {yen(v.rule.maxBid)}</>}。予算の額は変えません。承認：{v.rule.approvedAt.toLocaleString("ja-JP")}
          </p>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead className="text-left text-stone-600">
                <tr className="border-b border-stone-300">
                  <th className="py-1.5 pr-3 font-medium">キャンペーン</th>
                  <th className="py-1.5 pr-3 text-right font-medium">1日の予算</th>
                  <th className="py-1.5 pr-3 text-right font-medium">今日の使い具合</th>
                  <th className="py-1.5 pr-3 text-right font-medium">今の入札の割合</th>
                  <th className="py-1.5 font-medium">今日の時間ごとの使い具合（%）</th>
                </tr>
              </thead>
              <tbody>
                {v.campaigns.map((c) => {
                  const byHour = new Map(v.hourly.filter((h) => h.campaignId === c.campaignId).map((h) => [h.hour, h.usagePct]));
                  return (
                    <tr key={c.campaignId} className="border-b border-stone-100 last:border-0 align-top">
                      <td className="py-2 pr-3">{c.name}</td>
                      <td className="py-2 pr-3 text-right font-mono">{yen(c.dailyBudget)}</td>
                      <td className="py-2 pr-3 text-right font-mono">{c.usagePct === null ? "—" : `${Math.round(c.usagePct)}%`}</td>
                      <td className="py-2 pr-3 text-right font-mono">{c.lastPct === null ? "—" : `${c.lastPct}%`}</td>
                      <td className="py-2 font-mono text-xs text-stone-600">
                        {hours.filter((h) => byHour.has(h)).map((h) => `${h}時 ${Math.round(byHour.get(h)!)}`).join(" · ") || "まだ読んでいません"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PacingStopButton />
        </>
      ) : (
        <PacingStartForm campaigns={v.spCampaigns} capSet={capSet} />
      )}
      {v.changes.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-stone-700">自動で変えた記録（新しい順に30件）</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {v.changes.map((x, i) => (
              <li key={i} className={x.ok ? "text-stone-700" : "text-[#8a1c12]"}>
                <span className="font-mono text-xs">{x.at.toLocaleString("ja-JP")}</span> {x.campaignName}：{x.reason}（{x.targets}件）
                {x.error && <>・失敗：{x.error}</>}
              </li>
            ))}
          </ul>
        </details>
      )}
      <p className="text-xs text-stone-600">
        今は {PERIOD_LABEL[periodOf(nowHour, { peakStart: v.rule?.peakStart ?? 17, peakEnd: v.rule?.peakEnd ?? 23 })]} の時間帯です。予算の使い具合は、自動運用を止めていても毎時読んで残します（時間ごとの広告費のデータになります）。
      </p>
    </section>
  );
}

/** シリーズ（親 ASIN）ごとの広告費・全体の売上・TACoS（追加設計書 5章）。機種ではなくシリーズで良し悪しを見る */
function SeriesSection({ s30, s90, policies, ratio, sellable }: { s30: SeriesView; s90: SeriesView; policies: Map<string, SeriesPolicy>; ratio: number; sellable: Map<string, number> }) {
  const tacos90 = new Map(s90.rows.map((r) => [r.key, r.tacosPct]));
  const r90 = new Map(s90.rows.map((r) => [r.key, r]));
  const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;
  const p = (v: number | null) => (v === null ? "—" : `${v}%`);
  return (
    <section aria-labelledby="series-h" className="flex flex-col gap-3">
      <h2 id="series-h" className="text-lg font-bold">
        シリーズごとの広告と TACoS
        <span className="ml-2 text-sm font-normal text-stone-600">
          直近30日（{s30.start} 〜 {s30.end}）
        </span>
      </h2>
      <p className="text-sm leading-6 text-stone-700">
        お客様は広告で入った機種のページで別の構成に切り替えて買うので、シリーズ（出品台帳の親）でまとめます。TACoS ＝ 広告費 ÷ 全体の売上（広告を通らない売上も含む）。
        広告は SP の「広告した商品」の実績、全体の売上は Amazon の取引（入金に載った日）から。
      </p>
      {!s30.hasData ? (
        <p className="text-sm text-stone-600">まだ広告した商品ごとの実績がありません。広告の実績を読むついでに、日ごとに残していきます。</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
          <table className="w-full min-w-[60rem] text-sm tabular-nums">
            <thead className="text-left text-stone-600">
              <tr className="border-b border-stone-300">
                <th className="px-4 py-2 font-medium">シリーズ</th>
                <th className="px-4 py-2 text-right font-medium">クリック</th>
                <th className="px-4 py-2 text-right font-medium">広告費</th>
                <th className="px-4 py-2 text-right font-medium">広告経由の売上</th>
                <th className="px-4 py-2 text-right font-medium">うちほかの機種（中／外）</th>
                <th className="px-4 py-2 text-right font-medium">全体の売上</th>
                <th className="px-4 py-2 text-right font-medium">ACOS</th>
                <th className="px-4 py-2 text-right font-medium">TACoS（30日）</th>
                <th className="px-4 py-2 text-right font-medium">TACoS（90日）</th>
                <th className="px-4 py-2 font-medium">方針（TACoS の目標・決めた割合・オートの予算の割合）と案</th>
              </tr>
            </thead>
            <tbody>
              {s30.rows.map((r) => (
                <tr key={r.key} className="border-b border-stone-200 last:border-b-0">
                  <td className="px-4 py-2 font-medium">{r.name}</td>
                  <td className="px-4 py-2 text-right">{r.clicks.toLocaleString("ja-JP")}</td>
                  <td className="px-4 py-2 text-right">{yen(r.cost)}</td>
                  <td className="px-4 py-2 text-right">{yen(r.adSales)}</td>
                  <td className="px-4 py-2 text-right">
                    {yen(r.otherInSeries)}／{yen(r.otherOutside)}
                  </td>
                  <td className="px-4 py-2 text-right">{yen(r.totalSales)}</td>
                  <td className="px-4 py-2 text-right">{p(r.acosPct)}</td>
                  <td className="px-4 py-2 text-right font-medium">{p(r.tacosPct)}</td>
                  <td className="px-4 py-2 text-right">{p(tacos90.get(r.key) ?? null)}</td>
                  <td className="px-4 py-2">
                    {(() => {
                      const pol = policies.get(r.key);
                      const cur = pol?.ratioPct ?? ratio;
                      const n90 = r90.get(r.key);
                      const need = requiredClicks({ clicks: n90?.clicks ?? 0, orders: n90?.adOrders ?? 0 }, null).n;
                      const sug = suggestRatio({ tacosPct: r.tacosPct, targetPct: pol?.tacosTargetPct ?? null, ratioPct: cur, clicks: r.clicks, need, sellable: sellable.get(r.key) ?? null });
                      return (
                        <div className="flex flex-col gap-1">
                          {sug && <p className="text-xs leading-5 text-[#1a44b8]">{sug.reason}</p>}
                          {sellable.get(r.key) === 0 && <p className="text-xs text-stone-600">売れる在庫がないので、割合を上げる案は出しません。</p>}
                          {!pol?.tacosTargetPct && <p className="text-xs text-stone-600">TACoS の目標を決めると、割合の案が出ます（いまの割合 {cur}%）。</p>}
                          <SeriesPolicyForm seriesKey={r.key} tacos={pol?.tacosTargetPct ?? null} ratio={pol?.ratioPct ?? null} auto={pol?.autoSharePct ?? null} suggested={sug?.proposed ?? null} />
                        </div>
                      );
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {s30.unknownCost > 0 && <p className="text-xs text-stone-600">シリーズの分からない出品の広告費：{yen(s30.unknownCost)}（機種にひもづいていない出品）</p>}
    </section>
  );
}

/** 週1回の診断：広告かページか（追加設計書 9章。読むだけ） */
function DiagnosisSection({ d }: { d: { week: string; rows: DiagnosisRow[] } | null }) {
  const p = (v: number | null | undefined) => (v === null || v === undefined ? "—" : `${v}%`);
  const n = (v: number | null | undefined) => (v === null || v === undefined ? "—" : v.toLocaleString("ja-JP"));
  return (
    <section aria-labelledby="diag-h" className="flex flex-col gap-3">
      <h2 id="diag-h" className="text-lg font-bold">
        週1回の診断（広告かページか）
        {d && <span className="ml-2 text-sm font-normal text-stone-600">{d.week} の週（直近4週とその前の4週）</span>}
      </h2>
      {!d ? (
        <p className="text-sm text-stone-600">毎週月曜に作ります。広告した商品の実績とビジネスレポートがたまると出ます。</p>
      ) : (
        <div className="flex flex-col gap-3">
          {d.rows.map((r) => (
            <article key={r.seriesKey} className="flex flex-col gap-2 rounded-lg border border-stone-300 bg-white px-4 py-3">
              <h3 className="font-bold">{r.seriesName}</h3>
              <p className="text-xs leading-6 text-stone-700 tabular-nums">
                クリック率 {p(r.metrics.prev.ctrPct)} → {p(r.metrics.now.ctrPct)}　広告の成約率 {p(r.metrics.prev.adCvrPct)} → {p(r.metrics.now.adCvrPct)}　ページ全体の成約率{" "}
                {p(r.metrics.prev.pageCvrPct)} → {p(r.metrics.now.pageCvrPct)}　広告を除いた流入（目安） {n(r.metrics.prev.organicSessions)} → {n(r.metrics.now.organicSessions)}　TACoS{" "}
                {p(r.metrics.prev.tacosPct)} → {p(r.metrics.now.tacosPct)}
                {r.metrics.now.irrelevantCostPct != null && <>　関係ない語句の広告費 {p(r.metrics.now.irrelevantCostPct)}</>}
                {r.metrics.now.inBudgetPct != null && <>　予算内で配信できた時間 {p(r.metrics.now.inBudgetPct)}</>}
                {r.metrics.targetTacosPct !== null && `（目標 ${r.metrics.targetTacosPct}%）`}
              </p>
              {(r.adFixes.length > 0 || r.pageFixes.length > 0) && (
                <div className="grid gap-2 text-sm sm:grid-cols-2">
                  <div>
                    <p className="text-xs font-bold text-[#1a44b8]">広告で直すこと（Claude）</p>
                    <ul className="list-disc pl-5 leading-6">{r.adFixes.map((x, i) => <li key={i}>{x}</li>)}</ul>
                  </div>
                  <div>
                    <p className="text-xs font-bold text-[#1a44b8]">ページで直すこと（Claude）</p>
                    <ul className="list-disc pl-5 leading-6">{r.pageFixes.map((x, i) => <li key={i}>{x}</li>)}</ul>
                    <Link href="/listing" className="text-xs underline">出品台帳を開く</Link>
                  </div>
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

/** 機種の役割（追加設計書 6章）。代表が決める。最初はふつう */
function RolesSection({ roles, names, viab }: { roles: SkuRoleRow[]; names: Map<string, string>; viab: Map<number, Viability> }) {
  if (roles.length === 0) return null;
  return (
    <section aria-labelledby="roles-h" className="flex flex-col gap-3">
      <h2 id="roles-h" className="text-lg font-bold">機種の役割</h2>
      <p className="text-sm leading-6 text-stone-700">主力＝マニュアルの主力の広告グループに入れる入口の機種、スペック指名だけ＝その構成を名前で探す人にだけ出す、広告しない＝新しい広告に入れない。最初は「ふつう」です。</p>
      <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
        <table className="w-full min-w-[48rem] text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="px-4 py-2 font-medium">機種</th>
              <th className="px-4 py-2 font-medium">シリーズ</th>
              <th className="px-4 py-2 font-medium">役割</th>
            </tr>
          </thead>
          <tbody>
            {roles.map((r) => (
              <tr key={r.skuId} className="border-b border-stone-200 last:border-b-0">
                <td className="px-4 py-2">
                  <span className="font-mono text-xs">{r.code}</span> {r.name}
                </td>
                <td className="px-4 py-2 text-stone-700">{names.get(r.seriesKey) ?? "—"}</td>
                <td className="px-4 py-2">
                  <SkuRoleForm skuId={r.skuId} role={r.role} note={r.note} />
                  {r.kind === "parts" && viab.get(r.skuId) && (() => {
                    const v = viab.get(r.skuId)!;
                    return (
                      <p className={`mt-1 text-xs leading-5 ${v.viable ? "text-stone-700" : "text-red-800"}`}>
                        小物：1個の粗利 {v.unitGross.toLocaleString("ja-JP")}円 × 成約率 {v.cvrPct}%{v.provisional ? "（小物全体）" : ""} → 損益分岐のクリック単価 {v.breakevenCpc}円・1クリックの上限 {v.cap}円。
                        {!v.viable && (v.setSize ? ` 最低の入札（2円）に届かないので「広告しない」がおすすめです（${v.setSize}個のセットなら成り立ちます）。` : " 最低の入札（2円）に届かないので「広告しない」がおすすめです。")}
                      </p>
                    );
                  })()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 関連性の除外を自動にするかの材料（追加設計書 11章）。読むだけ。自動にするかは代表が決める（CLAUDE.md ルール4の書き換えが要る） */
function RelevanceRateSection({ r }: { r: { weeks: RateWeek[]; ready: boolean; streak: number } }) {
  if (r.weeks.length === 0) return null;
  return (
    <section aria-labelledby="rel-rate-h" className="flex flex-col gap-3">
      <h2 id="rel-rate-h" className="text-lg font-bold">関連性の除外：承認した割合（週ごと）</h2>
      <p className="text-sm leading-6 text-stone-700">
        Claude が「関係ない」と仕分けた語句の除外の案を、どれだけ承認したか。承認した割合 ＝ 承認 ÷（承認＋却下）。目安：終わった週が{AUTO_RULE.weeks}週続けて、決めた案が{AUTO_RULE.minDecided}件以上・承認した割合が{AUTO_RULE.overPct}%を超えたら、自動にするかを決める。
      </p>
      <p className={`text-sm font-medium ${r.ready ? "text-[#1d5b2a]" : "text-stone-700"}`}>
        {r.ready ? `目安を${AUTO_RULE.weeks}週続けて満たしました。自動にするかを決められます。` : `目安を満たした週：${r.streak}／${AUTO_RULE.weeks}週（続けて）`}
      </p>
      <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
        <table className="w-full min-w-[32rem] text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="px-4 py-2 font-medium">週（月曜から）</th>
              <th className="px-4 py-2 text-right font-medium">承認</th>
              <th className="px-4 py-2 text-right font-medium">却下</th>
              <th className="px-4 py-2 text-right font-medium">期限切れ</th>
              <th className="px-4 py-2 text-right font-medium">承認した割合</th>
            </tr>
          </thead>
          <tbody>
            {r.weeks.map((w) => (
              <tr key={w.week} className="border-b border-stone-200 last:border-b-0">
                <td className="px-4 py-2 font-mono text-xs">{w.week}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.approved}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.rejected}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.expired}</td>
                <td className="px-4 py-2 text-right tabular-nums">{w.ratePct === null ? "—" : `${w.ratePct}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** 「マニュアルを作る」案（追加設計書 8章）。新しい広告の下書きへつなぐだけで、作るのは承認してから */
function ManualNeededSection({ rows }: { rows: { seriesKey: string; name: string; listingIds: number[]; terms: { term: string; bid: number | null }[] }[] }) {
  const list = rows.filter((r) => r.listingIds.length > 0 && r.terms.length > 0);
  if (list.length === 0) return null;
  return (
    <section aria-labelledby="manual-needed-h" className="flex flex-col gap-3">
      <h2 id="manual-needed-h" className="text-lg font-bold">マニュアルを作る案</h2>
      <p className="text-sm leading-6 text-stone-700">
        オートの広告で売れた語句を昇格させたいのに、同じシリーズのマニュアルの広告がありません。「下書きを作る」で、出品とキーワード（完全一致・入札の案）を入れた新しい広告の画面を開きます。保存して承認するまで、Amazon には何も作りません。
      </p>
      <ul className="flex flex-col gap-2">
        {list.map((r) => {
          const qs = new URLSearchParams();
          for (const id of r.listingIds.slice(0, 50)) qs.append("listing", String(id));
          qs.set("kw", r.terms.map((t) => [t.term.replaceAll(",", " "), "完全一致", t.bid ?? ""].filter((x) => x !== "").join(", ")).join("\n"));
          return (
            <li key={r.seriesKey} className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-300 bg-white px-4 py-3 text-sm">
              <span className="font-medium">{r.name}</span>
              <span className="text-stone-700">昇格させたい語句 {r.terms.length}件（{r.terms.slice(0, 3).map((t) => t.term).join("、")}{r.terms.length > 3 ? " など" : ""}）</span>
              <Link href={`/ads/new?${qs.toString()}`} className="ml-auto font-medium text-[#1a44b8] underline">下書きを作る</Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 部品の名前だけの検索語句 → 小物の広告のキーワード候補（追加設計書 14章）。見せるだけで、自動では足さない */
function ComponentTermsSection({ rows }: { rows: RouteCandidate[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="comp-terms-h" className="flex flex-col gap-3">
      <h2 id="comp-terms-h" className="text-lg font-bold">小物の広告のキーワード候補</h2>
      <p className="text-sm leading-6 text-stone-700">PC の広告に来た、部品の名前だけの検索語句（直近90日）です。PC では除外を提案しています。同じ型番の小物を広告するときのキーワードに使えます。自動では足しません。</p>
      <div className="overflow-x-auto rounded-lg border border-stone-300 bg-white">
        <table className="w-full min-w-[40rem] text-sm">
          <thead className="text-left text-stone-600">
            <tr className="border-b border-stone-300">
              <th className="px-4 py-2 font-medium">検索語句</th>
              <th className="px-4 py-2 text-right font-medium">表示</th>
              <th className="px-4 py-2 text-right font-medium">クリック</th>
              <th className="px-4 py-2 font-medium">回せる小物</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.term} className="border-b border-stone-200 last:border-b-0">
                <td className="px-4 py-2">
                  {r.term}
                  {r.already && <span className="ml-2 text-xs text-stone-600">（キーワードにあり）</span>}
                </td>
                <td className="px-4 py-2 text-right tabular-nums">{r.impressions.toLocaleString("ja-JP")}</td>
                <td className="px-4 py-2 text-right tabular-nums">{r.clicks.toLocaleString("ja-JP")}</td>
                <td className="px-4 py-2">
                  {r.skus.map((k) => (
                    <span key={k.id} className="mr-2 inline-block">
                      <span className="font-mono text-xs">{k.code}</span> {k.name}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const SALE_STATUS: Record<SaleRow["status"], string> = { registered: "承認待ち", approved: "承認済み（開始前）", active: "セール中", ended: "終わった", cancelled: "取り消し", blocked: "始められなかった" };

/** セール（追加設計書 7章）。入札の倍率は承認した期間だけ自動。予算の上乗せ・戻しは案を承認して反映 */
function SalesSection({ sales, results, campaigns }: { sales: SaleRow[]; results: Map<number, { during: SaleTotals; before: SaleTotals }>; campaigns: { id: string; name: string }[] }) {
  const t = (d: Date) => d.toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const line = (x: SaleTotals) => `表示 ${x.impressions.toLocaleString("ja-JP")}・クリック ${x.clicks.toLocaleString("ja-JP")}・広告費 ${x.cost.toLocaleString("ja-JP")}円・注文 ${x.orders}・売上 ${x.sales.toLocaleString("ja-JP")}円`;
  return (
    <section aria-labelledby="sale-h" className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-5 py-4">
      <h2 id="sale-h" className="text-lg font-bold">セール</h2>
      <p className="text-sm leading-6 text-stone-700">
        承認したセールの期間だけ、時間帯の自動運用が入札に倍率を掛けます（基本の入札 × 時間帯の割合 × 倍率。1クリックの上限・1日の上限は超えません）。1日の予算の上乗せは、承認したときに予算の案を作り、承認して反映します（自動では変えません）。終わったら戻す案を出します。セールの日は、ふだんの判定の集計から外します。
      </p>
      <SaleForm campaigns={campaigns} />
      <p className="text-sm leading-6 text-stone-700">
        機種を選ぶセール：<Link href="/ads/new?sale=1" className="font-medium text-[#1a44b8] underline">専用のキャンペーンを終わる日時つきで作る</Link>
        （予算は広告の1日の上限・PC／小物の内訳の中から出します。上乗せはしません。作るのは下書きを承認してから）
      </p>
      {sales.length > 0 && (
        <ul className="flex flex-col gap-2">
          {sales.map((x) => (
            <li key={x.id} className="flex flex-col gap-1 rounded-md border border-stone-200 px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{x.name}</span>
                <Tag tone={x.status === "active" ? "blue" : x.status === "registered" ? "amber" : "gray"}>{SALE_STATUS[x.status]}</Tag>
                <span className="text-stone-700">{t(x.startsAt)} 〜 {t(x.endsAt)}・倍率 {x.bidPct}%・上乗せ {x.budgetAdd.toLocaleString("ja-JP")}円 × {x.campaignIds.length}本</span>
              </div>
              {x.blockReason && <p className="text-xs text-red-800">{x.blockReason}</p>}
              {results.get(x.id) && (
                <p className="text-xs leading-5 text-stone-700">
                  期間中：{line(results.get(x.id)!.during)}<br />直前の同じ長さ：{line(results.get(x.id)!.before)}
                </p>
              )}
              {["registered", "approved", "active"].includes(x.status) && <SaleButtons id={x.id} canApprove={x.status === "registered"} canCancel />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
type SaleTotals = { impressions: number; clicks: number; cost: number; orders: number; sales: number };
