"use server";

import { refresh } from "next/cache";
import { enqueueReadOrderMail } from "@/lib/ai/gateway";
import { runClaudeFallbacks } from "@/lib/ai/fallback";
import { runPurchaseAutomation } from "@/lib/purchase-auto";
import { requirePurchaser } from "@/lib/auth/session";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { disconnectGmail } from "@/lib/gmail/connection";
import { importPurchaseMails } from "@/lib/gmail/import";

// Gmail（仕入れのメール）の操作。最初に requirePurchaser で「代表・工場長がログインしているか」を確かめる。
// Gmail は読むだけ。作るのは仕入れの下書き（確定は人が行う）。

export type GmailState = { ok: boolean; message: string; at: number } | null;

export async function readGmailNowAction(_prev: GmailState, formData: FormData): Promise<GmailState> {
  const viewer = await requirePurchaser("/settings/gmail");
  const config = gmailConfigFromEnv();
  if (!config) return { ok: false, message: "この環境には Gmail の鍵がありません。", at: Date.now() };
  const d = formData.get("days");
  const days = d === "60" ? 60 : d === "14" ? 14 : 3;
  const r = await importPurchaseMails(config, { kind: "user", userId: viewer.user.id }, "manual", days);
  if (!r.ok) return { ok: false, message: `読めませんでした：${r.error}`, at: Date.now() };
  // 読めた注文はすぐ自動で仕入れにする（事務所の AI で読めなかったものは Claude に回す）
  await runClaudeFallbacks();
  const auto = await runPurchaseAutomation();
  refresh();
  const s = r.summary;
  return {
    ok: true,
    message: `最近${days}日のメール ${s.listed}通のうち、新しく ${s.read}通を読みました${s.reread ? `（うち ${s.reread}通は、前に「注文ではない」「読めない」としたメールの読み直し）` : ""}：下書き ${s.drafts}件、発送・配達の知らせ ${s.shipping}件、もうある ${s.duplicate}件、注文のメールではない ${s.notOrder}件${s.errors ? `、AI が読む・読めなかった ${s.errors}件` : ""}。自動で仕入れにした ${auto.confirmed}件・経費に回した ${auto.expense}件。${s.remaining ? `まだ ${s.remaining}通あります。もう一度押すと続きを読みます。` : ""}`,
    at: Date.now(),
  };
}

export async function disconnectGmailAction(_prev: GmailState, formData: FormData): Promise<GmailState> {
  const viewer = await requirePurchaser("/settings/gmail");
  if (formData.get("sure") !== "1") return { ok: false, message: "確かめのチェックを入れてください。", at: Date.now() };
  const done = await disconnectGmail(viewer.user.id);
  refresh();
  return { ok: done, message: done ? "Gmail との接続を解除しました。" : "つないでいません。", at: Date.now() };
}

/** 読めなかったショップのメールを、ローカルLLMに（もう一度）読ませる */
export async function readMailWithAiAction(_prev: GmailState, formData: FormData): Promise<GmailState> {
  const viewer = await requirePurchaser("/settings/gmail");
  const id = Number(formData.get("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "そのメールの記録はありません。", at: Date.now() };
  const r = await enqueueReadOrderMail(viewer.user.id, id);
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
