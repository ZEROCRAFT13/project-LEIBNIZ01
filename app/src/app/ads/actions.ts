"use server";

import { refresh } from "next/cache";
import { requireAds } from "@/lib/auth/session";
import { addAiNotes } from "@/lib/amazon-ads/ai-notes";
import { approveProposal, generateProposals, rejectProposal, setTargetRatioPct } from "@/lib/amazon-ads/proposals";

// 広告の変更案の操作。代表だけ（ルール4：広告の変更は人の承認を通す）。
// 「承認して反映」を押したときだけ広告 API で変える。

export type AdsActionState = { ok: boolean; message: string } | null;

const idOf = (formData: FormData) => {
  const id = Number(formData.get("id"));
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

export async function approveAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const id = idOf(formData);
  if (!id) return { ok: false, message: "案が見つかりません。" };
  const r = await approveProposal(viewer.user.id, id);
  refresh();
  return r;
}

export async function rejectAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const id = idOf(formData);
  if (!id) return { ok: false, message: "案が見つかりません。" };
  const r = await rejectProposal(viewer.user.id, id);
  refresh();
  return r;
}

export async function regenerateAction(): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const r = await generateProposals({ kind: "user", userId: viewer.user.id });
  const ai = await addAiNotes().catch(() => ({ ran: true as const, ok: false, notes: 0, overall: 0, dropped: 0, error: "補足を付けられませんでした" }));
  refresh();
  const aiMsg = ai.ran ? (ai.ok ? `Claude の補足 ${ai.notes}件。` : `Claude の補足は付けられませんでした（${ai.error ?? "不明"}）。`) : "";
  return { ok: true, message: `案を作り直しました（新しい案 ${r.created}件・そのまま ${r.kept}件・古くなった ${r.expired}件）。${aiMsg}` };
}

export async function ratioAction(_prev: AdsActionState, formData: FormData): Promise<AdsActionState> {
  const viewer = await requireAds("/ads");
  const pct = Number(formData.get("pct"));
  const r = await setTargetRatioPct({ kind: "user", userId: viewer.user.id }, pct);
  refresh();
  return r;
}
