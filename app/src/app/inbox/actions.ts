"use server";

import { refresh } from "next/cache";
import { requireInbox } from "@/lib/auth/session";
import { setConversationStatus } from "@/lib/pii/inbox";
import type { ConversationStatus } from "@/lib/pii/inbox-calc";

// 受信箱の操作。代表・サポート担当だけ。状態を変えるだけで、お客様には何も送らない（送信は承認つきで別に作る）

const STATUSES: ConversationStatus[] = ["needs_reply", "waiting_customer", "closed", "spam"];

export async function setStatusAction(formData: FormData): Promise<void> {
  const viewer = await requireInbox("/inbox");
  const id = Number(formData.get("id"));
  const to = String(formData.get("to") ?? "") as ConversationStatus;
  if (!STATUSES.includes(to)) return;
  const r = await setConversationStatus({ kind: "user", userId: viewer.user.id }, id, to);
  if (r.ok) refresh();
}
