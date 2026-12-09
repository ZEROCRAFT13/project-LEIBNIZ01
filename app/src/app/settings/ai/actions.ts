"use server";

import { refresh } from "next/cache";
import { enqueuePing, issueWorker, pinWorkerModel, revokeWorker } from "@/lib/ai/gateway";
import { requireManager } from "@/lib/auth/session";

// ローカルLLMの設定。最初に requireManager で「代表・管理者がログインしているか」を確かめる。
// 合言葉は発行したこの1回だけ画面に返す（DB にはハッシュだけ。ログにも残さない）。

export type AiState = { ok: boolean; message: string; token?: string; at: number } | null;

export async function aiSettingAction(_prev: AiState, formData: FormData): Promise<AiState> {
  const viewer = await requireManager("/settings/ai");
  const uid = viewer.user.id;
  const op = formData.get("op");
  if (op === "issue") {
    const r = await issueWorker(uid, formData.get("name"));
    if (!r.ok) return { ok: false, message: r.message, at: Date.now() };
    refresh();
    return { ok: true, message: `「${r.name}」を登録しました。下の合言葉は今しか表示しません。サーバーの設定ファイルに入れてください。`, token: r.token, at: Date.now() };
  }
  const id = Number(formData.get("id"));
  const r =
    op === "revoke"
      ? await revokeWorker(uid, id)
      : op === "pin"
        ? await pinWorkerModel(uid, id)
        : op === "ping"
          ? await enqueuePing(uid)
          : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
