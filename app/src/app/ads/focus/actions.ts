"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireAds } from "@/lib/auth/session";
import { parseKeywordLines, parseListingIds, LIMITS } from "@/lib/amazon-ads/create-calc";
import { createFocusDrafts } from "@/lib/amazon-ads/focus";
import { parseRivalForm } from "@/lib/amazon-ads/focus-calc";
import { addRival, removeRival } from "@/lib/amazon-ads/rivals";

// 自社商品と想定敵の広告の操作。代表だけ。作るのは下書きまで（ルール4）

export type FocusState = { ok: boolean; message: string } | null;
const num = (v: FormDataEntryValue | null) => Number(String(v ?? "").normalize("NFKC").replace(/[,円\s]/g, ""));

export async function focusDraftAction(_prev: FocusState, formData: FormData): Promise<FocusState> {
  const viewer = await requireAds("/ads/focus");
  const purpose = formData.get("purpose");
  if (purpose !== "own" && purpose !== "rival") return { ok: false, message: "広告の目的が分かりません。画面を読み直してください。" };
  const listingIds = parseListingIds(formData.getAll("listingId"));
  if (!listingIds) return { ok: false, message: `広告する出品を1〜${LIMITS.listingsMax}個選んでください。` };
  const bid = num(formData.get("bid"));
  if (!Number.isInteger(bid) || bid < LIMITS.bidMin || bid > LIMITS.bidMax) return { ok: false, message: `入札は ${LIMITS.bidMin}〜${LIMITS.bidMax.toLocaleString("ja-JP")}円の整数にしてください。` };
  const kw = purpose === "own" ? parseKeywordLines(String(formData.get("keywords") ?? "")) : null;
  if (kw && !kw.ok) return kw;
  const r = await createFocusDrafts(viewer.user.id, { purpose, listingIds, totalBudget: num(formData.get("totalBudget")), bid, keywords: kw?.keywords });
  if (!r.ok) return r;
  redirect("/ads#drafts");
}

export async function addRivalAction(_prev: FocusState, formData: FormData): Promise<FocusState> {
  const viewer = await requireAds("/ads/focus");
  const v = parseRivalForm({ scope: formData.get("scope"), stance: formData.get("stance"), value: formData.get("value"), label: formData.get("label") });
  if (!v.ok) return v;
  const r = await addRival(viewer.user.id, v.value);
  refresh();
  return r;
}

export async function removeRivalAction(_prev: FocusState, formData: FormData): Promise<FocusState> {
  const viewer = await requireAds("/ads/focus");
  const id = num(formData.get("id"));
  if (!Number.isInteger(id) || id <= 0) return { ok: false, message: "登録が分かりません。画面を読み直してください。" };
  const r = await removeRival(viewer.user.id, id);
  refresh();
  return r;
}
