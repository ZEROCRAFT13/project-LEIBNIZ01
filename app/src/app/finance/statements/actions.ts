"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { setWalletableEnabled, syncFreeeStatements } from "@/lib/freee/statements";
import { todayJst } from "@/lib/format";

// 口座・カードの明細の操作。最初に requireFinance で「代表・管理がログインしているか」を確かめる。
// freee からは読むだけ（何も送らない）。

export type StatementState = { ok: boolean; message: string; at: number } | null;

/** freee から口座と明細を今すぐ読む */
export async function syncStatementsNowAction(): Promise<StatementState> {
  const viewer = await requireFinance("/finance/statements");
  const config = freeeConfigFromEnv();
  if (!config) return { ok: false, message: "この環境には freee の鍵がありません。", at: Date.now() };
  const r = await syncFreeeStatements(config, { kind: "user", userId: viewer.user.id }, "manual", todayJst());
  if (!r.ok) return { ok: false, message: `読めませんでした：${r.error}`, at: Date.now() };
  refresh();
  const s = r.summary;
  return {
    ok: true,
    message: `読みました：口座 ${s.read}件、明細 ${s.fetched}件（新しく ${s.inserted}件、変わった ${s.updated}件${s.skipped ? `、読まなかった ${s.skipped}件` : ""}）`,
    at: Date.now(),
  };
}

/** 口座の明細を読むか */
export async function toggleWalletableAction(_prev: StatementState, formData: FormData): Promise<StatementState> {
  const viewer = await requireFinance("/finance/statements");
  const r = await setWalletableEnabled(viewer.user.id, Number(formData.get("id")), formData.get("enabled") === "1");
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
