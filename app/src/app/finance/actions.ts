"use server";

import { refresh } from "next/cache";
import { syncAmazonFinance } from "@/lib/amazon/finance-sync";
import { createSpApi, spApiConfigFromEnv } from "@/lib/amazon/sp-api";
import { requireFinance } from "@/lib/auth/session";

// 売上・入金の操作。最初に requireFinance で「代表・管理がログインしているか」を確かめる。
// Amazon からは読むだけ（何も送らない）。

export type FinanceState = { ok: boolean; message: string; at: number } | null;

/** Amazon から入金と取引を今すぐ取り込む */
export async function syncFinanceNowAction(): Promise<FinanceState> {
  await requireFinance("/finance");
  const config = spApiConfigFromEnv();
  if (!config) return { ok: false, message: "SP-API のキーが設定されていません（app/.env.local）。", at: Date.now() };
  const r = await syncAmazonFinance(createSpApi(config), "manual");
  if (!r.ok) return { ok: false, message: `取り込めませんでした：${r.error}`, at: Date.now() };
  refresh();
  const s = r.summary;
  const warn = [
    s.skippedTransactions ? `読めなかった取引が ${s.skippedTransactions}件あります（そのまとまりは毎日取り直します）` : "",
    s.skippedGroups ? `円でない・読めない入金のまとまりが ${s.skippedGroups}件あります` : "",
  ].filter(Boolean);
  return {
    ok: true,
    message: `取り込みました：入金のまとまり ${s.groups}件（取り直し ${s.refreshed}件）、取引 ${s.transactions}件${warn.length ? `。${warn.join("。")}` : ""}`,
    at: Date.now(),
  };
}
