"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireManager } from "@/lib/auth/session";
import { confirmDirectOrder, createDirectOrder, updateDirectOrder } from "@/lib/direct";
import { parseDirectOrderInput } from "@/lib/direct-calc";
import type { FbmState } from "@/app/fbm/actions";
import { parseCustomerEmail } from "@/lib/pii/customer-login-calc";
import { saveOrderEmail } from "@/lib/pii/order-contact";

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
  return done(await confirmDirectOrder(await actor(formData), idOf(formData)));
}
