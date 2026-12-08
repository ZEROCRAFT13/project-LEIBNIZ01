"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { registerPurchaseDeal, resolveUnknownDeal, saveDealSettings } from "@/lib/freee/purchase-deals";
import { todayJst } from "@/lib/format";

// freee への記帳の操作。最初に requireFinance で「代表・管理がログインしているか」を確かめる。
// freee に書くのは「登録」を押したときだけ（1件ずつ。ルール4）。

export type DealState = { ok: boolean; message: string; at: number } | null;
const PATH = "/finance/freee-deals";

export async function saveDealSettingsAction(_prev: DealState, formData: FormData): Promise<DealState> {
  const viewer = await requireFinance(PATH);
  const config = freeeConfigFromEnv();
  if (!config) return { ok: false, message: "この環境には freee の鍵がありません。", at: Date.now() };
  const r = await saveDealSettings(viewer.user.id, config, {
    accountItem: Number(formData.get("accountItem")),
    taxCode: Number(formData.get("taxCode")),
    section: Number(formData.get("section")),
  });
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}

export async function registerDealAction(_prev: DealState, formData: FormData): Promise<DealState> {
  const viewer = await requireFinance(PATH);
  const config = freeeConfigFromEnv();
  if (!config) return { ok: false, message: "この環境には freee の鍵がありません。", at: Date.now() };
  const r = await registerPurchaseDeal(viewer.user.id, config, Number(formData.get("purchaseId")), todayJst());
  refresh();
  return { ...r, at: Date.now() };
}

export async function resolveDealAction(_prev: DealState, formData: FormData): Promise<DealState> {
  const viewer = await requireFinance(PATH);
  const raw = String(formData.get("freeeDealId") ?? "").normalize("NFKC").trim();
  const r = await resolveUnknownDeal(viewer.user.id, Number(formData.get("rowId")), raw === "" ? null : /^\d{1,15}$/.test(raw) ? Number(raw) : -1);
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
