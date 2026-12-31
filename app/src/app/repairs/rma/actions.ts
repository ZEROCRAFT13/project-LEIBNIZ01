"use server";

import { refresh } from "next/cache";
import { requireInbox } from "@/lib/auth/session";
import { resolveRma, sendRma } from "@/lib/rma";

// メーカー保証（RMA）の記録。代表・サポート担当だけ。外には何も送らない

export type RmaState = { ok: boolean; message: string } | null;

export async function sendAction(itemId: number, input: { supplierId: string; rmaNo: string; reason: string }): Promise<RmaState> {
  const viewer = await requireInbox("/repairs/rma");
  const r = await sendRma({ kind: "user", userId: viewer.user.id }, Number(itemId) || 0, input);
  if (r.ok) refresh();
  return r;
}

export async function resolveAction(caseId: number, result: string, input: { serial: string; amount: string; note: string }): Promise<RmaState> {
  const viewer = await requireInbox("/repairs/rma");
  const r = await resolveRma({ kind: "user", userId: viewer.user.id }, Number(caseId) || 0, result, input);
  if (r.ok) refresh();
  return r;
}
