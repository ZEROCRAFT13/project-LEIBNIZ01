"use server";

import { refresh } from "next/cache";
import { requireInbox } from "@/lib/auth/session";
import { saveSignatures } from "@/lib/inbox-settings";

// 受信箱の設定（返信の署名）。代表・サポート担当だけ。

export type InboxSettingsState = { ok: boolean; message: string } | null;

export async function saveSignaturesAction(_prev: InboxSettingsState, formData: FormData): Promise<InboxSettingsState> {
  const viewer = await requireInbox("/settings/inbox");
  const r = await saveSignatures({ kind: "user", userId: viewer.user.id }, { gmail: formData.get("gmail"), amazon: formData.get("amazon") });
  if (r.ok) refresh();
  return r;
}
