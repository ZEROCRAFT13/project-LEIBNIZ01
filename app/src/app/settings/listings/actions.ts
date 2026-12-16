"use server";

import { refresh } from "next/cache";
import { importListingsNow, registerReportListing, registerSuggested } from "@/lib/amazon/listings-report";
import { createSpApi, spApiConfigFromEnv } from "@/lib/amazon/sp-api";
import { requireManager } from "@/lib/auth/session";

// Amazon の出品（出品詳細レポート）の取り込みと、機種へのひもづけ。代表・管理者だけ。

export type ListingsState = { ok: boolean; message: string } | null;

export async function importNowAction(): Promise<ListingsState> {
  await requireManager("/settings/listings");
  const config = spApiConfigFromEnv();
  if (!config) return { ok: false, message: "この環境では SP-API を使えません（本番だけ）。" };
  const r = await importListingsNow(createSpApi(config));
  refresh();
  return { ok: r.status === "imported" || r.status === "waiting", message: r.message };
}

export async function registerAction(_prev: ListingsState, formData: FormData): Promise<ListingsState> {
  const viewer = await requireManager("/settings/listings");
  const sellerSku = String(formData.get("sellerSku") ?? "");
  const skuId = Number(formData.get("skuId"));
  if (!/^[!-~]{1,40}$/.test(sellerSku) || !Number.isSafeInteger(skuId) || skuId <= 0) return { ok: false, message: "機種を選んでください。" };
  const r = await registerReportListing(viewer.user.id, sellerSku, skuId);
  if (r.ok) refresh();
  return r;
}

export async function registerSuggestedAction(): Promise<ListingsState> {
  const viewer = await requireManager("/settings/listings");
  const r = await registerSuggested(viewer.user.id);
  refresh();
  return r;
}
