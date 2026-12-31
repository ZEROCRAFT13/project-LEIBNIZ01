"use server";

import { refresh } from "next/cache";
import { createSkusFromProposals } from "@/lib/amazon/listing-skus";
import { importListingsNow, registerReportListing, registerSuggested } from "@/lib/amazon/listings-report";
import { isSellerSku } from "@/lib/amazon/seller-sku";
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
  if (!isSellerSku(sellerSku) || !Number.isSafeInteger(skuId) || skuId <= 0) return { ok: false, message: "機種を選んでください。" };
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

/** 案から機種を作る。key があればその案だけ（似た機種があっても）、なければ似た機種がない案をすべて */
export async function createSkusAction(_prev: ListingsState, formData: FormData): Promise<ListingsState> {
  const viewer = await requireManager("/settings/listings");
  const key = formData.get("key");
  if (key !== null && (typeof key !== "string" || key.length > 500 || /\p{Cc}/u.test(key) || key === "")) return { ok: false, message: "案の指定が正しくありません。" };
  const r = await createSkusFromProposals(viewer.user.id, key ? [key] : undefined);
  refresh();
  return r;
}
