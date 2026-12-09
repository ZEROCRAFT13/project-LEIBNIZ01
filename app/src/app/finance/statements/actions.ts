"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { setWalletableEnabled, syncFreeeStatements } from "@/lib/freee/statements";
import { ignoreStatement, matchStatement, unmatchStatement } from "@/lib/statement-matching";
import { addExpenseRule, classifyStatement } from "@/lib/expenses";
import { todayJst, yen } from "@/lib/format";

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
    message: `読みました：口座 ${s.read}件、明細 ${s.fetched}件（新しく ${s.inserted}件、変わった ${s.updated}件${s.skipped ? `、読めなかった ${s.skipped}件` : ""}${s.notSupplier ? `、仕入先でもデビットでも経費のルールでもない銀行の出金 ${s.notSupplier}件（${yen(s.notSupplierAmount)}）は入れていません` : ""}）。自動で照合：${s.matched}件、経費の区分を自動で付けた：${s.expenses}件`,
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

/** 明細の照合：結ぶ・経費にする・未照合に戻す・対象外にする */
export async function statementMatchAction(_prev: StatementState, formData: FormData): Promise<StatementState> {
  const lineId = Number(formData.get("lineId"));
  const viewer = await requireFinance(Number.isSafeInteger(lineId) && lineId > 0 ? `/finance/statements/${lineId}` : "/finance/statements");
  const op = formData.get("op");
  const r =
    op === "match"
      ? await matchStatement(viewer.user.id, lineId, Number(formData.get("purchaseId")))
      : op === "expense"
        ? await classifyWithRule(viewer.user.id, lineId, formData)
      : op === "ignore"
        ? await ignoreStatement(viewer.user.id, lineId)
        : op === "unmatch"
          ? await unmatchStatement(viewer.user.id, lineId)
          : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}

/** 経費の区分を付け、選んでいればお店の名前でルールも作る（次からは自動で付く） */
async function classifyWithRule(actorId: number, lineId: number, formData: FormData) {
  const categoryId = Number(formData.get("categoryId"));
  const r = await classifyStatement(actorId, lineId, categoryId);
  if (!r.ok || formData.get("makeRule") !== "1") return r;
  const rule = await addExpenseRule(actorId, formData.get("pattern"), categoryId);
  return { ok: true as const, message: `${r.message}${rule.ok ? rule.message : `ルールは作れませんでした：${rule.message}`}` };
}
