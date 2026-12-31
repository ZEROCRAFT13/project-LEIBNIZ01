"use server";

import { cookies } from "next/headers";
import { enqueueReplyDraft } from "@/lib/ai/gateway";
import { customerBrandName } from "@/lib/brand";
import { getCompanyProfile } from "@/lib/company";
import { privacyText } from "@/lib/customer-privacy";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { maskEmail, type OrderInquiry, type OrderView } from "@/lib/order-page-calc";
import { mailTextApproved } from "@/lib/order-notices";
import { customerLoginReady, findCustomer, requestCode, verifyCode } from "@/lib/pii/customer-login";
import { inboxAddressesFromEnv } from "@/lib/pii/inbox-calc";
import { getOrderContact } from "@/lib/pii/order-contact";
import { confirmSerial, type SerialResult } from "@/lib/order-serial";
import { findOrder, orderView } from "@/lib/pii/order-page";
import { myInquiry, postInquiry, type InquiryMessage } from "@/lib/pii/page-inquiry";

// 進み具合のページの処理。社内のログインとは別で、鍵の合う注文だけを返す。鍵は URL に入れず、本文で受ける。
// 進み具合は鍵だけで見られる。お問い合わせのやり取りは、注文のメールアドレスに届く確認コードで、
// 本人と確かめた方（Cookie のログイン）にだけ見せる。リンクを受け取った別の方には見せない

const COOKIE = "zb_customer";
type Result = { ok: true } | { ok: false; message: string };
const NO_ORDER: Result = { ok: false, message: "ページを開き直してください。" };
export type OrderPage = OrderView & { inquiry: OrderInquiry };

/** 鍵の合う注文で、ログイン中の方が注文したご本人なら、その注文 */
async function mine(token: string) {
  const o = await findOrder(token);
  const me = o && (await findCustomer((await cookies()).get(COOKIE)?.value));
  return o && me?.customerId === o.customerId ? o : null;
}

/** お問い合わせを受けられるか：メールの文面が確かめ済みで、個人情報の取り扱いのページが出ていて、確認コードを送れる環境だけ */
const inquiryOpen = async () =>
  (await mailTextApproved()) && privacyText(customerBrandName(), await getCompanyProfile()) !== null && (await customerLoginReady(gmailConfigFromEnv()));

export async function orderAction(token: string): Promise<OrderPage | null> {
  const o = await findOrder(token);
  const [view, contact] = o ? await Promise.all([orderView(o.orderId), getOrderContact(o.orderId)]) : [null, null];
  if (!view || !contact) return null;
  const signedIn = (await mine(token)) !== null;
  return { ...view, inquiry: signedIn || (await inquiryOpen()) ? { signedIn, sendTo: maskEmail(contact.email) } : null };
}

/** 届いた製品のシリアルを確かめる。合えば、製品のページ（保証・製品登録）を開く管理番号を返す */
export async function confirmSerialAction(token: string, serial: string): Promise<SerialResult> {
  const o = await findOrder(token);
  return o ? confirmSerial(o.orderId, serial) : { ok: false, message: "ページを開き直してください。" };
}

/** 確認コードを、注文に登録されたアドレスに送る（あて先は画面から受け取らない） */
export async function sendOrderCodeAction(token: string): Promise<Result> {
  const o = await findOrder(token);
  const contact = o && (await getOrderContact(o.orderId));
  if (!o || !contact || !(await inquiryOpen())) return NO_ORDER;
  const config = gmailConfigFromEnv();
  return requestCode({ orderId: o.orderId }, contact.email, { config, inboxAddresses: inboxAddressesFromEnv(process.env, config?.domain) });
}

export async function verifyOrderCodeAction(token: string, code: string, agreed: boolean): Promise<Result> {
  const o = await findOrder(token);
  const contact = o && (await getOrderContact(o.orderId));
  if (!contact) return NO_ORDER;
  const r = await verifyCode(contact.email, code, agreed === true);
  if (!r.ok) return r;
  (await cookies()).set(COOKIE, r.token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/r", expires: r.expiresAt });
  return { ok: true };
}

export async function orderInquiryAction(token: string): Promise<InquiryMessage[] | null> {
  const o = await mine(token);
  return o && myInquiry(o.customerId, { orderId: o.orderId });
}

export async function postOrderInquiryAction(token: string, text: string): Promise<Result> {
  const o = await mine(token);
  if (!o) return { ok: false, message: "時間がたったので、ページを開き直して、もう一度確認コードを入れてください。" };
  const r = await postInquiry(o.customerId, { orderId: o.orderId }, text);
  // 返信の下書きをローカルLLMに頼む（準備ができていなければ何もしない。送るのは人）
  if (r.conversationId) await enqueueReplyDraft({ kind: "system" }, r.conversationId).catch(() => null);
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}
