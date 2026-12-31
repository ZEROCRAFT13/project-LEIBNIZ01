import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading } from "@/components/ui";
import { getTargetRatioPct, listManualNeeded, listOpenProposals, listRecentDecisions } from "@/lib/amazon-ads/proposals";
import { listCampaignBids } from "@/lib/amazon-ads/bids";
import { listCampaignListings, listCampaigns } from "@/lib/amazon-ads/campaigns";
import { topSearchTerms } from "@/lib/amazon-ads/summary";
import { seriesSummary } from "@/lib/amazon-ads/series";
import { getSeriesPolicies, listMainCampaigns, listSkuRoles, partsViability, sellableBySeries } from "@/lib/amazon-ads/policy";
import type { Viability } from "@/lib/amazon-ads/policy-calc";
import { latestDiagnosis } from "@/lib/amazon-ads/diagnosis";
import { getAiOverall } from "@/lib/amazon-ads/ai-notes";
import { CLAUDE_MODEL } from "@/lib/ai/claude-calc";
import { requireAds } from "@/lib/auth/session";
import { countMySubscriptions, pushPublicKey } from "@/lib/push/push";
import { PushControl } from "./push";
import { budgetCapStatus, subcapStatus } from "@/lib/amazon-ads/cap";
import { componentTermCandidates } from "@/lib/amazon-ads/component-route";
import { relevanceApprovalWeeks } from "@/lib/amazon-ads/relevance";
import { pacingView } from "@/lib/amazon-ads/pacing";
import { jstHourMinute } from "@/lib/amazon-ads/pacing-calc";
import { ymdHm } from "@/lib/format";
import { RatioForm, RegenerateButton } from "./forms";
import { listSales, saleResult } from "@/lib/amazon-ads/sale";
import { listDrafts } from "@/lib/amazon-ads/create";
import { CampaignsSection } from "./sections/campaigns";
import { CapSection } from "./sections/cap";
import { DiagnosisSection } from "./sections/diagnosis";
import { DraftsSection } from "./sections/drafts";
import { PacingSection } from "./sections/pacing";
import { RolesSection, SeriesSection } from "./sections/policies";
import { OpenProposalsSection, RecentDecisionsSection } from "./sections/proposals";
import { SalesSection } from "./sections/sales";
import { ComponentTermsSection, ManualNeededSection, RelevanceRateSection, SearchTermsSection } from "./sections/search-terms";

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
  const [pacing, campaigns, campaignListings, campaignBids, s30, s90] = await Promise.all([pacingView(), listCampaigns(), listCampaignListings(), listCampaignBids(), seriesSummary(30), seriesSummary(90)]);
  const [policies, roles, diagnosis, sales, subcaps, sellable, mains] = await Promise.all([getSeriesPolicies(), listSkuRoles(), latestDiagnosis(), listSales(), subcapStatus(), sellableBySeries(), listMainCampaigns()]);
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
      <CapSection cs={cs} subcaps={subcaps} />

      <CampaignsSection campaigns={campaigns} listings={campaignListings} bids={campaignBids} />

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

      <OpenProposalsSection open={open} />

      <DraftsSection drafts={drafts} />

      <RecentDecisionsSection recent={recent} />

      <SeriesSection s30={s30} s90={s90} policies={policies} ratio={ratio} sellable={sellable} />
      <PushControl publicKey={pushPublicKey()} devices={pushDevices} />
      <SalesSection sales={sales} results={saleResults} campaigns={campaigns.filter((c) => c.adProduct === "sp" && c.state === "ENABLED").map((c) => ({ id: c.campaignId, name: c.name }))} />
      <DiagnosisSection d={diagnosis} />
      <RelevanceRateSection r={relevanceRate} />
      <RolesSection roles={roles} names={new Map(s90.rows.map((r) => [r.key, r.name]))} viab={viab} mains={mains} />
      <ManualNeededSection rows={manualNeeded} />
      <ComponentTermsSection rows={componentTerms} />

      <SearchTermsSection terms={terms} />

      <p className="text-sm">
        <Link href="/sales">売上・広告の実績を見る</Link>
      </p>
    </>
  );
}
