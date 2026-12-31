"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireManager } from "@/lib/auth/session";
import { confirmDirectOrder, createDirectOrder, updateDirectOrder } from "@/lib/direct";
import { markFbmShipped } from "@/lib/fbm";
import { parseDirectOrderInput } from "@/lib/direct-calc";
import type { FbmState } from "@/app/fbm/actions";
import { parseCustomerEmail } from "@/lib/pii/customer-login-calc";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import type { OrderMailKind } from "@/lib/order-mail-calc";
import { approveMailText, postOrderNotice, resolveOrderNotice } from "@/lib/order-notices";
import { inboxAddressesFromEnv } from "@/lib/pii/inbox-calc";
import { saveOrderEmail } from "@/lib/pii/order-contact";
import { sendOrderMail } from "@/lib/pii/order-mail";

// 直販の注文の操作。最初に requireManager で「代表・工場長がログインしているか」を確かめる

const idOf = (formData: FormData) => Number(formData.get("orderId"));

async function actor(formData: FormData): Promise<number> {
  const id = idOf(formData);
  return (await requireManager(Number.isSafeInteger(id) && id > 0 ? `/direct/${id}` : "/direct")).user.id;
}

function done(r: { ok: boolean; message: string }): FbmState {
  if (r.ok) refresh();
  return { ok: r.ok, message: r.message, at: Date.now() };
}

/** 注文を登録して開く。メールアドレスは、注文を作ってから個人情報の窓口に入れる（失敗したら、開いた画面で入れ直せる） */
export async function createDirectAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  const userId = await actor(formData);
  const parsed = parseDirectOrderInput(Object.fromEntries(formData), new Date());
  if (!parsed.ok) return { ok: false, message: parsed.errors.join(" "), at: Date.now() };
  const email = String(formData.get("email") ?? "").trim();
  if (email && !parseCustomerEmail(email)) return { ok: false, message: "メールアドレスの形を確かめてください。", at: Date.now() };
  const r = await createDirectOrder(userId, parsed.value);
  if (!r.ok || !("id" in r) || !r.id) return { ok: false, message: r.message, at: Date.now() };
  if (email) await saveOrderEmail(userId, r.id, email);
  redirect(`/direct/${r.id}`);
}

export async function updateDirectAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  const userId = await actor(formData);
  const parsed = parseDirectOrderInput(Object.fromEntries(formData), new Date());
  if (!parsed.ok) return { ok: false, message: parsed.errors.join(" "), at: Date.now() };
  return done(await updateDirectOrder(userId, idOf(formData), parsed.value));
}

export async function emailAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  return done(await saveOrderEmail(await actor(formData), idOf(formData), formData.get("email")));
}

export async function confirmAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  const userId = await actor(formData);
  return withMail(userId, idOf(formData), "confirmed", await confirmDirectOrder(userId, idOf(formData)));
}

/** 済んだことを先に伝え、続けてメールの結果を出す（メールが送れなくても、確定・発送は取り消さない） */
async function withMail(userId: number, orderId: number, kind: OrderMailKind, r: { ok: boolean; message: string }): Promise<FbmState> {
  if (!r.ok) return done(r);
  const m = await mail(userId, orderId, kind);
  return done({ ok: true, message: `${r.message}${m.message}` });
}

function mail(userId: number, orderId: number, kind: OrderMailKind) {
  const config = gmailConfigFromEnv();
  return sendOrderMail(userId, orderId, kind, { config, inboxAddresses: inboxAddressesFromEnv(process.env, config?.domain) });
}

/** 発送した（追跡番号をメールで知らせる） */
export async function shipDirectAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  const userId = await actor(formData);
  const id = idOf(formData);
  return withMail(userId, id, "shipped", await markFbmShipped(userId, id, String(formData.get("delayReason") ?? "") || null));
}

/** 同じメールをもう一度送る */
export async function resendAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  const userId = await actor(formData);
  const kind = formData.get("kind");
  if (kind !== "confirmed" && kind !== "shipped" && kind !== "notice") return { ok: false, message: "送るメールを選んでください。", at: Date.now() };
  const r = await mail(userId, idOf(formData), kind);
  refresh();
  return { ...r, at: Date.now() };
}

/** お知らせを出す。直販はお客様のページに出してメールでも送る。Amazon の自社出荷は社内の記録だけ */
export async function noticeAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  const userId = await actor(formData);
  const id = idOf(formData);
  const r = await postOrderNotice(userId, id, formData.get("body"), formData.get("shipBy"));
  return formData.get("direct") === "1" ? withMail(userId, id, "notice", r) : done(r);
}

export async function resolveNoticeAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  return done(await resolveOrderNotice(await actor(formData), idOf(formData)));
}

/** お客様へのメールの文面を認める（代表だけ） */
export async function approveMailTextAction(_prev: FbmState, formData: FormData): Promise<FbmState> {
  const viewer = await requireManager("/direct");
  if (!viewer.roles.includes("ceo")) return { ok: false, message: "文面を認められるのは代表だけです。", at: Date.now() };
  return done(await approveMailText(viewer.user.id, formData.get("version")));
}
