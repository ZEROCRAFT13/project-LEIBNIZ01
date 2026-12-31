"use server";

import { refresh } from "next/cache";
import { requireInbox } from "@/lib/auth/session";
import { inboxSetup } from "@/lib/pii/inbox-import";
import { sendRepairNotice } from "@/lib/pii/repair-notice";
import type { RepairStep } from "@/lib/repair-calc";
import { swapPart, undoSwap } from "@/lib/repair-parts";
import { createRepair, stepRepair } from "@/lib/repairs";

// 修理の操作。代表・サポート担当だけ。お客様にメールで知らせるのは、印を付けて押したときだけ（ルール4）

export type RepairFormState = { ok: boolean; message: string } | null;

export async function stepAction(id: number, step: RepairStep, notify: boolean, input: Record<string, string>): Promise<RepairFormState> {
  const viewer = await requireInbox("/repairs");
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "その修理はありません。" };
  const actor = { kind: "user" as const, userId: viewer.user.id };
  const r = await stepRepair(actor, id, step, input);
  if (!r.ok) return r;
  let message = r.message;
  if (notify === true) {
    const setup = inboxSetup();
    const sent = await sendRepairNotice(actor, id, setup.ok ? { config: setup.config, inboxAddresses: setup.addresses } : { config: null, inboxAddresses: null });
    message += sent ? "お客様にメールで知らせました。" : "お知らせのメールは送れませんでした（お客様は、ページを開くと見られます）。";
  }
  refresh();
  return { ok: true, message };
}

export async function createAction(code: string, symptom: string): Promise<RepairFormState> {
  const viewer = await requireInbox("/repairs");
  const r = await createRepair({ kind: "user", userId: viewer.user.id }, code, symptom);
  if (r.ok) refresh();
  return { ok: r.ok, message: r.message };
}

/** 部品を交換した記録 */
export async function swapAction(id: number, input: { unitPartId: string; code: string; reason: string; disposal: string }): Promise<RepairFormState> {
  const viewer = await requireInbox("/repairs");
  const r = await swapPart({ kind: "user", userId: viewer.user.id }, Number(id) || 0, input);
  if (r.ok) refresh();
  return r;
}

export async function undoSwapAction(id: number, installedId: number): Promise<RepairFormState> {
  const viewer = await requireInbox("/repairs");
  const r = await undoSwap({ kind: "user", userId: viewer.user.id }, Number(id) || 0, Number(installedId) || 0);
  if (r.ok) refresh();
  return r;
}
