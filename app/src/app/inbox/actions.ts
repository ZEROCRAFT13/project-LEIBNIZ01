"use server";

import { refresh } from "next/cache";
import { requireInbox, requireManager } from "@/lib/auth/session";
import { eraseCustomerOf } from "@/lib/pii/customer-erase";
import { setConversationStatus } from "@/lib/pii/inbox";
import { inboxSetup } from "@/lib/pii/inbox-import";
import { discardReplyDraft, saveReplyDraft, sendReply } from "@/lib/pii/reply";
import { enqueueReplyDraft } from "@/lib/ai/gateway";
import type { ConversationStatus } from "@/lib/pii/inbox-calc";

// 受信箱の操作。代表・サポート担当だけ。お客様に送るのは「承認して送る」を押したときだけ（ルール4）

const STATUSES: ConversationStatus[] = ["needs_reply", "waiting_customer", "closed", "spam"];

export async function setStatusAction(formData: FormData): Promise<void> {
  const viewer = await requireInbox("/inbox");
  const id = Number(formData.get("id"));
  const to = String(formData.get("to") ?? "") as ConversationStatus;
  if (!STATUSES.includes(to)) return;
  const actor = { kind: "user" as const, userId: viewer.user.id };
  const r = await setConversationStatus(actor, id, to);
  // 迷惑メールから受信箱に戻した会話には、返信の下書きを頼む（ローカルLLMの準備ができていなければ何もしない）
  if (r.ok && r.from === "spam" && to === "needs_reply") await enqueueReplyDraft(actor, id).catch(() => null);
  if (r.ok) refresh();
}

export type ReplyState = { ok: boolean; message: string } | null;

const convId = (formData: FormData) => {
  const id = Number(formData.get("id"));
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
};

/** 返信の下書きを保存する（送らない） */
export async function saveReplyAction(_prev: ReplyState, formData: FormData): Promise<ReplyState> {
  const viewer = await requireInbox("/inbox");
  const r = await saveReplyDraft({ kind: "user", userId: viewer.user.id }, convId(formData), formData.get("text"));
  if (r.ok) refresh();
  return r;
}

export async function discardReplyAction(_prev: ReplyState, formData: FormData): Promise<ReplyState> {
  const viewer = await requireInbox("/inbox");
  const r = await discardReplyDraft({ kind: "user", userId: viewer.user.id }, convId(formData));
  refresh();
  return r;
}

/** 承認して送る：いまの本文を下書きに保存してから、押した人の承認で送る */
export async function sendReplyAction(_prev: ReplyState, formData: FormData): Promise<ReplyState> {
  const viewer = await requireInbox("/inbox");
  const actor = { kind: "user" as const, userId: viewer.user.id };
  const id = convId(formData);
  if (formData.get("resume") !== "1") {
    const saved = await saveReplyDraft(actor, id, formData.get("text"));
    if (!saved.ok) return saved;
  }
  const setup = inboxSetup();
  const r = await sendReply(actor, id, setup.ok ? { config: setup.config, inboxAddresses: setup.addresses } : { config: null, inboxAddresses: null });
  refresh();
  return r;
}

/** お客様から頼まれて、個人情報を消す（代表・管理だけ。元に戻せない） */
export async function eraseCustomerAction(conversationId: number): Promise<{ ok: boolean; message: string }> {
  const viewer = await requireManager("/inbox");
  const r = await eraseCustomerOf({ kind: "user", userId: viewer.user.id }, conversationId);
  if (r.ok) refresh();
  return r;
}

/** ローカルLLMに返信の下書きを頼む（下書きは返信の欄に入るだけ。送らない） */
export async function requestDraftAction(_prev: ReplyState, formData: FormData): Promise<ReplyState> {
  const viewer = await requireInbox("/inbox");
  const r = await enqueueReplyDraft({ kind: "user", userId: viewer.user.id }, convId(formData));
  refresh();
  return r;
}
