"use server";

import { refresh } from "next/cache";
import { requireInbox, requireManager } from "@/lib/auth/session";
import { saveLineAck, saveSignatures } from "@/lib/inbox-settings";

// 受信箱の設定（返信の署名）。代表・サポート担当だけ。

export type InboxSettingsState = { ok: boolean; message: string } | null;

export async function saveSignaturesAction(_prev: InboxSettingsState, formData: FormData): Promise<InboxSettingsState> {
  const viewer = await requireInbox("/settings/inbox");
  const r = await saveSignatures({ kind: "user", userId: viewer.user.id }, { gmail: formData.get("gmail"), amazon: formData.get("amazon") });
  if (r.ok) refresh();
  return r;
}

/** LINE の自動の案内。自動でお客様に届く文なので、代表・管理だけが変えられる（ルール4） */
export async function saveLineAckAction(_prev: InboxSettingsState, text: string): Promise<InboxSettingsState> {
  const viewer = await requireManager("/settings/inbox");
  const r = await saveLineAck({ kind: "user", userId: viewer.user.id }, text);
  if (r.ok) refresh();
  return r;
}
