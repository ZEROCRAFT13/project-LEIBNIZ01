"use server";

import { refresh } from "next/cache";
import { requireAds } from "@/lib/auth/session";
import { addAiNotes } from "@/lib/amazon-ads/ai-notes";
import { approveProposal, generateProposals, rejectProposal, setTargetRatioPct } from "@/lib/amazon-ads/proposals";
import { createFromDraft, discardDraft, loadSbAssets, recommendKeywords, recommendProductTargets, saveDraft, saveSbDraft, saveSdDraft, type ProductTargetRecs, type SbAssets } from "@/lib/amazon-ads/create";
import type { KeywordRec, SbFormat } from "@/lib/amazon-ads/create-calc";
import { EXTRA_GROUPS_MAX, parseDraftForm, parseEndsAt, parseExtraGroupsForm, parseListingIds, parseSbForm, parseSdForm } from "@/lib/amazon-ads/create-calc";
import { redirect } from "next/navigation";
import { planWithClaude } from "@/lib/amazon-ads/plan";
import { setBudgetCap, setSubcap } from "@/lib/amazon-ads/cap";
import { removeSubscription, saveSubscription, sendTestPush } from "@/lib/push/push";
import { readBudgetUsageNow, startPacing, stopPacing } from "@/lib/amazon-ads/pacing";
import { changeCampaign, type CampaignChange } from "@/lib/amazon-ads/campaigns";
import { changeBids } from "@/lib/amazon-ads/bids";
import { parseBidChanges } from "@/lib/amazon-ads/bids-calc";
import { parsePacingForm } from "@/lib/amazon-ads/pacing-calc";
import { parsePct } from "@/lib/amazon-ads/policy-calc";
import { markCampaignMain, markListingsMain, setSeriesPolicy, setSkuRole } from "@/lib/amazon-ads/policy";
import { parseSaleForm } from "@/lib/amazon-ads/sale-calc";
import { approveSale, cancelSale, registerSale } from "@/lib/amazon-ads/sale";

// 広告の変更案の操作。代表だけ（ルール4：広告の変更は人の承認を通す）。
// 「承認して反映」を押したときだけ広告 API で変える。

export type AdsActionState = { ok: boolean; message: string } | null;

const idOf = (formData: FormData) => {
  const id = Number(formData.get("id"));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

export async function approveAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const id = idOf(formData);
  if (!id) return { ok: false, message: "案が見つかりません。" };
  const r = await approveProposal(viewer.user.id, id);
  refresh();
  return r;
}

/** 今の予算の使い具合を読む（読むだけ。広告は変えない） */
export async function readUsageAction(): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await readBudgetUsageNow(viewer.user.id);
  refresh();
  return r;
}

/** 代表が画面でキャンペーンを直す（名前・1日の予算・停止・再開・削除）。押したときだけ広告 API で変える */
export async function campaignAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const campaignId = String(formData.get("campaignId") ?? "");
  if (!/^[0-9]{1,30}$/.test(campaignId)) return { ok: false, message: "キャンペーンが見つかりません。" };
  const k = formData.get("kind");
  const change: CampaignChange | null =
    k === "rename"
      ? { kind: "rename", name: formData.get("name") }
      : k === "budget"
        ? { kind: "budget", value: formData.get("value") }
        : k === "pause" || k === "resume" || k === "archive"
          ? { kind: k }
          : null;
  if (!change) return { ok: false, message: "操作が正しくありません。" };
  const r = await changeCampaign(viewer.user.id, campaignId, change);
  refresh();
  return r;
}

/** キャンペーンの入札を変える（押したときに広告 API で変わる） */
export async function bidAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const campaignId = String(formData.get("campaignId") ?? "");
  const changes = parseBidChanges(formData.get("changes"));
  if (!/^[0-9]{1,30}$/.test(campaignId) || !changes) return { ok: false, message: "入札は 2円以上の整数で入れてください。" };
  const r = await changeBids(viewer.user.id, campaignId, changes);
  refresh();
  return r;
}

export async function rejectAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const id = idOf(formData);
  if (!id) return { ok: false, message: "案が見つかりません。" };
  const r = await rejectProposal(viewer.user.id, id);
  refresh();
  return r;
}

export async function regenerateAction(): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await generateProposals({ kind: "user", userId: viewer.user.id });
  const ai = await addAiNotes().catch(() => ({ ran: true as const, ok: false, notes: 0, overall: 0, dropped: 0, error: "補足を付けられませんでした" }));
  refresh();
  const aiMsg = ai.ran ? (ai.ok ? `Claude の補足 ${ai.notes}件。` : `Claude の補足は付けられませんでした（${ai.error ?? "不明"}）。`) : "";
  return { ok: true, message: `案を作り直しました（新しい案 ${r.created}件・そのまま ${r.kept}件・古くなった ${r.expired}件）。${aiMsg}` };
}

export async function ratioAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const pct = Number(formData.get("pct"));
  const r = await setTargetRatioPct({ kind: "user", userId: viewer.user.id }, pct);
  refresh();
  return r;
}

/** 「選んだ機種を主力にする」にチェックがあれば、下書きができたあとで役割を付ける */
async function markMain(userId: number, formData: FormData, listingIds: number[]): Promise<void> {
  if (formData.get("markMain") === "1") await markListingsMain(userId, listingIds);
}

/** 新しい広告の下書きを保存する（まだ何も作らない） */
export async function saveDraftAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads/new");
  const kind = formData.get("kind");
  if (kind === "T00020" || kind === "T00030") {
    const sd = parseSdForm({
      tactic: kind,
      name: formData.get("name"),
      listingId: formData.get("listingId"),
      listingIds: formData.getAll("listingId"),
      dailyBudget: formData.get("dailyBudget"),
      defaultBid: formData.get("defaultBid"),
      kinds: formData.getAll("sdKind"),
      asins: formData.get("asins"),
      lookback: formData.get("lookback"),
    });
    if (!sd.ok) return sd;
    const r = await saveSdDraft(viewer.user.id, sd.value);
    if (!r.ok) return r;
    await markMain(viewer.user.id, formData, sd.value.listingIds);
    redirect("/ads#drafts");
  }
  const SB_KINDS: Record<string, SbFormat> = {
    sb_video: "video",
    sb_brand_video: "brand_video",
    sb_collection_manual: "collection_manual",
    sb_collection_auto: "collection_auto",
    sb_spotlight: "spotlight",
  };
  if (typeof kind === "string" && Object.hasOwn(SB_KINDS, kind)) {
    const brand = String(formData.get("brand") ?? "");
    const cut = brand.indexOf("|");
    const cardAsins = formData.getAll("cardAsin");
    const cardHeadlines = formData.getAll("cardHeadline");
    const cardUrls = formData.getAll("cardUrl");
    const sb = parseSbForm({
      format: SB_KINDS[kind],
      name: formData.get("name"),
      listingId: formData.get("listingId"),
      dailyBudget: formData.get("dailyBudget"),
      defaultBid: formData.get("defaultBid"),
      keywords: formData.get("keywords"),
      brandEntityId: cut > 0 ? brand.slice(0, cut) : "",
      brandName: cut > 0 ? brand.slice(cut + 1) : "",
      video: formData.get("video"),
      logo: formData.get("logo"),
      headline: formData.get("headline"),
      landingUrl: formData.get("landingUrl"),
      landingType: formData.get("landingType"),
      asins: formData.get("asins"),
      cards: cardAsins.map((asin, i) => ({ asin, headline: cardHeadlines[i], url: cardUrls[i] })),
    });
    if (!sb.ok) return sb;
    const r = await saveSbDraft(viewer.user.id, sb.value);
    if (!r.ok) return r;
    await markMain(viewer.user.id, formData, [sb.value.listingId]);
    redirect("/ads#drafts");
  }
  const v = parseDraftForm({
    targeting: kind,
    name: formData.get("name"),
    listingId: formData.get("listingId"),
    listingIds: formData.getAll("listingId"),
    dailyBudget: formData.get("dailyBudget"),
    defaultBid: formData.get("defaultBid"),
    keywords: formData.get("keywords"),
    targets: formData.get("targets"),
  });
  if (!v.ok) return v;
  // セール専用のキャンペーンの終わる日時（追加設計書 7章）
  const ends = parseEndsAt(formData.get("endsAt"), new Date());
  if (!ends.ok) return ends;
  v.value.endsAt = ends.endsAt;
  if (v.value.targeting === "manual") {
    // 手で足す広告グループ（追加設計書 6章）
    const count = Math.min(EXTRA_GROUPS_MAX + 1, Number(formData.get("extraCount") ?? 0) || 0);
    const eg = parseExtraGroupsForm(
      Array.from({ length: count }, (_, i) => ({ name: formData.get(`extraName_${i}`), keywords: formData.get(`extraKeywords_${i}`), listingIds: formData.getAll(`extraListing_${i}`) })),
      v.value.listingIds,
    );
    if (!eg.ok) return eg;
    if (eg.groups.length > 0) v.value.extraGroups = eg.groups;
  }
  const r = await saveDraft(viewer.user.id, v.value);
  if (!r.ok) return r;
  await markMain(viewer.user.id, formData, v.value.listingIds);
  redirect("/ads#drafts");
}

/** 承認して作る（広告 API で本当に作る） */
export async function createDraftAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const id = idOf(formData);
  if (!id) return { ok: false, message: "下書きが見つかりません。" };
  const r = await createFromDraft(viewer.user.id, id);
  refresh();
  return r;
}

export async function discardDraftAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const id = idOf(formData);
  if (!id) return { ok: false, message: "下書きが見つかりません。" };
  const r = await discardDraft(viewer.user.id, id);
  refresh();
  return r;
}

export type RecState = { ok: true; keywords: KeywordRec[] } | { ok: false; message: string } | null;

/** おすすめキーワードを見る（読むだけ。何も作らない） */
export async function recommendAction(_prev: RecState, formData: FormData): Promise<RecState> {
  const viewer = await requireAds("/ads/new");
  const ids = parseListingIds(formData.getAll("listingId"));
  if (!ids) return { ok: false, message: "広告する機種（出品）を選んでください。" };
  return recommendKeywords(viewer.user.id, ids);
}

export type ProductRecState = ({ ok: true } & ProductTargetRecs) | { ok: false; message: string } | null;

/** 商品ターゲティングで狙う先の候補を見る（読むだけ。何も作らない） */
export async function productRecAction(_prev: ProductRecState, formData: FormData): Promise<ProductRecState> {
  const viewer = await requireAds("/ads/new");
  const ids = parseListingIds(formData.getAll("listingId"));
  if (!ids) return { ok: false, message: "広告する機種（出品）を選んでください。" };
  return recommendProductTargets(viewer.user.id, ids);
}

export type SbAssetsState = ({ ok: true } & SbAssets) | { ok: false; message: string } | null;

/** SB に使うブランドと、Amazon に登録済みの動画・ロゴを読む（読むだけ。何も作らない） */
export async function sbAssetsAction(): Promise<SbAssetsState> {
  const viewer = await requireAds("/ads/new");
  return loadSbAssets(viewer.user.id);
}

export type PlanState = { ok: false; message: string } | null;

/** Claude に新しい広告（SP のオート・マニュアル・商品ターゲティングのうち選んだもの）の設定を考えてもらい、下書きを作る（まだ Amazon には作らない） */
export async function planAction(_prev: PlanState, formData: FormData): Promise<PlanState> {
  const viewer = await requireAds("/ads/new");
  const ids = parseListingIds(formData.getAll("listingId"));
  if (!ids) return { ok: false, message: "広告する出品を選んでください。" };
  const num = (v: FormDataEntryValue | null) => Number(String(v ?? "").normalize("NFKC").replace(/[,円%\s]/g, ""));
  const total = num(formData.get("totalBudget"));
  // 作る種類（チェックしたもの）と、それぞれの割合
  const weights: Partial<Record<"auto" | "manual" | "product", number>> = {};
  for (const k of formData.getAll("planKind")) {
    if (k === "auto" || k === "manual" || k === "product") weights[k] = num(formData.get(`planWeight_${k}`));
  }
  if (Object.keys(weights).length === 0) return { ok: false, message: "作る種類を1つ以上選んでください。" };
  const r = await planWithClaude(viewer.user.id, ids, total, { weights });
  if (!r.ok) return r;
  await markMain(viewer.user.id, formData, ids);
  redirect("/ads#drafts");
}

export type CapState = { ok: boolean; message: string } | null;

/** 広告の1日の上限を決める・変える（代表だけ。消せない） */
export async function capAction(_prev: CapState, formData: FormData): Promise<CapState> {
  const viewer = await requireAds("/ads");
  const r = await setBudgetCap(viewer.user.id, formData.get("cap"));
  refresh();
  return r;
}

export type PacingState = { ok: boolean; message: string } | null;

/** 時間帯の自動運用を始める（代表の承認。CLAUDE.md ルール4の例外の「承認した運用ルール」） */
export async function startPacingAction(_prev: PacingState, formData: FormData): Promise<PacingState> {
  const viewer = await requireAds("/ads");
  const v = parsePacingForm({
    peakStart: formData.get("peakStart"),
    peakEnd: formData.get("peakEnd"),
    minPct: formData.get("minPct"),
    maxPct: formData.get("maxPct"),
    campaignIds: formData.getAll("campaignId"),
  });
  if (!v.ok) return v;
  const r = await startPacing(viewer.user.id, v.value);
  refresh();
  return r;
}

/** 止める（自動で変えた入札を基本に戻す） */
export async function stopPacingAction(): Promise<PacingState> {
  const viewer = await requireAds("/ads");
  const r = await stopPacing(viewer.user.id);
  refresh();
  return r;
}

/** 方針表：シリーズの TACoS の目標・決めた割合・オートの予算の割合（代表が決める。追加設計書 6章） */
export async function seriesPolicyAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const tacos = parsePct(formData.get("tacos"), 0.1, 100, 1);
  const ratio = parsePct(formData.get("ratio"), 50, 100);
  const auto = parsePct(formData.get("auto"), 0, 100);
  if (tacos === "bad" || ratio === "bad" || auto === "bad") return { ok: false, message: "TACoS の目標は 0.1〜100%、割合は 50〜100%、オートの割合は 0〜100% で入れてください。" };
  const r = await setSeriesPolicy(viewer.user.id, String(formData.get("key") ?? ""), { tacosTargetPct: tacos, ratioPct: ratio, autoSharePct: auto });
  refresh();
  return r;
}

/** 機種の役割（主力／ふつう／スペック指名だけ／広告しない） */
export async function skuRoleAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await setSkuRole(viewer.user.id, Number(formData.get("skuId")), formData.get("role"), String(formData.get("note") ?? ""));
  refresh();
  return r;
}

/** 名前に「主力」が入ったキャンペーンの機種を、まとめて「主力」にする */
export async function campaignMainAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await markCampaignMain(viewer.user.id, String(formData.get("campaignId") ?? ""));
  refresh();
  return r;
}

/** セール（追加設計書 7章）：登録・承認・取り消しは代表だけ */
export async function registerSaleAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const v = parseSaleForm(
    { name: formData.get("name"), campaignIds: formData.getAll("campaignId"), starts: formData.get("starts"), ends: formData.get("ends"), bidPct: formData.get("bidPct"), budgetAdd: formData.get("budgetAdd") },
    new Date(),
  );
  if (!v.ok) return v;
  const r = await registerSale(viewer.user.id, v.sale);
  refresh();
  return r;
}

export async function saleDecisionAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const id = idOf(formData);
  if (!id) return { ok: false, message: "セールが見つかりません。" };
  const r = formData.get("do") === "approve" ? await approveSale(viewer.user.id, id) : await cancelSale(viewer.user.id, id);
  refresh();
  return r;
}

/** 内訳：PC と小物それぞれの1日の上限（代表が決める。消せない） */
export async function subcapAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await setSubcap(viewer.user.id, formData.get("grp"), formData.get("cap"));
  refresh();
  return r;
}

/** この端末で至急の知らせ（Web プッシュ）を受け取る・やめる・試す */
export async function pushSubscribeAction(subscription: unknown, label: string | null): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await saveSubscription(viewer.user.id, subscription, label);
  refresh();
  return r;
}
export async function pushUnsubscribeAction(endpoint: string): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await removeSubscription(viewer.user.id, endpoint);
  refresh();
  return r;
}
export async function pushTestAction(): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  return sendTestPush(viewer.user.id);
}
