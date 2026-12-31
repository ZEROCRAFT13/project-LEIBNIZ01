"use server";

import { refresh } from "next/cache";
import { requireInbox } from "@/lib/auth/session";
import { decideRequest } from "@/lib/registration-requests";

export type DecisionState = { ok: boolean; message: string } | null;

/** 製品登録の申し込みを認めるか断る。代表・サポート担当だけ */
export async function decideAction(id: number, d: { approve: boolean; note: string; orderNo: string; shipDate: string }): Promise<DecisionState> {
  const viewer = await requireInbox("/registrations");
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "その申し込みはありません。" };
  const r = await decideRequest({ kind: "user", userId: viewer.user.id }, id, { ...d, approve: d.approve === true });
  if (r.ok) refresh();
  return r;
}
