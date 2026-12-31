"use server";

import { cookies } from "next/headers";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { inboxAddressesFromEnv } from "@/lib/pii/inbox-calc";
import { enqueueReplyDraft } from "@/lib/ai/gateway";
import { inquiryUnitId, myInquiry, postInquiry, type InquiryMessage } from "@/lib/pii/page-inquiry";
import { returnAddresses, saveReturnAddress } from "@/lib/pii/customer-address";
import type { ReturnAddress } from "@/lib/pii/customer-address-calc";
import { findCustomer, logoutCustomer, requestCode, verifyCode } from "@/lib/pii/customer-login";
import { productUnitId, unitDetail, type ProductDetail } from "@/lib/product-page";
import { answerEstimate, cancelMyRepair, myRepair, repairRefusal, requestRepair, type MyRepair } from "@/lib/repairs";
import { SYMPTOMS } from "@/lib/repair-calc";
import { registerProduct, registrationOpen, type RegisterResult } from "@/lib/registration";
import { myStatus, myUnitId, oldLabelUnitId, requestRegistration, type MyStatus } from "@/lib/registration-requests";

// お客様が使う処理。社内のログインとは別で、管理番号と製品シリアルの両方が合うときだけ動く（lib/product-page）。
// 製品シリアルなし（serial が null）で動くのは、古いシールの個体の申し込みと、登録した本人が中身を見るときだけ。
// 製品シリアル・アドレス・確認コードは URL に入れず、ここに本文で送る（アクセスの記録に残さない）。
// 登録する人は、Cookie のログインからだけ決める（画面から来た値を使わない）。

const COOKIE = "zb_customer";
const token = async () => (await cookies()).get(COOKIE)?.value;
type Result = { ok: true } | { ok: false; message: string };
const EXPIRED: Result = { ok: false, message: "時間がたったので、ページを開き直して、もう一度メールアドレスを確かめてください。" };
const NO_UNIT: Result = { ok: false, message: "製品シリアルが合いません。ページを開き直してください。" };
const REFUSED: Result = { ok: false, message: "いまは製品登録を受け付けていません。ページを開き直してください。" };

/** ログインしていなければ null */
export type Me = MyStatus | null;
export type CustomerView = ProductDetail & { open: boolean; me: Me };

const unitFor = (mgmtNo: string, serial: string | null) => (serial === null ? oldLabelUnitId(mgmtNo) : productUnitId(mgmtNo, serial));

export async function lookUpProduct(mgmtNo: string, serial: string | null): Promise<CustomerView | null> {
  const customer = await findCustomer(await token());
  const id = serial !== null ? await productUnitId(mgmtNo, serial) : customer && (await myUnitId(customer.customerId, mgmtNo));
  const d = id === null ? null : await unitDetail(id);
  if (id === null || !d) return null;
  return { ...d, open: await registrationOpen(), me: customer && (await myStatus(customer.customerId, id)) };
}

/** ログインしたあとの、登録と申し込みの様子 */
export async function statusAction(mgmtNo: string, serial: string | null): Promise<Me> {
  const customer = await findCustomer(await token());
  const id = customer && (await unitFor(mgmtNo, serial));
  return customer && id ? myStatus(customer.customerId, id) : null;
}

/** 人に確かめてもらう申し込み */
export async function requestAction(mgmtNo: string, serial: string | null, reason: string, orderNo: string): Promise<Result | "signed_out"> {
  const customer = await findCustomer(await token());
  if (!customer) return "signed_out";
  const r = await requestRegistration(customer.customerId, mgmtNo, serial, reason, orderNo);
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}

export async function sendCodeAction(mgmtNo: string, serial: string | null, email: string): Promise<Result> {
  const unitId = (await registrationOpen()) ? await unitFor(mgmtNo, serial) : null;
  if (unitId === null) return REFUSED;
  const config = gmailConfigFromEnv();
  return requestCode(unitId, email, { config, inboxAddresses: inboxAddressesFromEnv(process.env, config?.domain) });
}

export async function verifyCodeAction(mgmtNo: string, serial: string | null, email: string, code: string, agreed: boolean): Promise<Result> {
  if (!(await registrationOpen()) || (await unitFor(mgmtNo, serial)) === null) return REFUSED;
  const r = await verifyCode(email, code, agreed === true);
  if (!r.ok) return r;
  (await cookies()).set(COOKIE, r.token, { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "lax", path: "/r", expires: r.expiresAt });
  return { ok: true };
}

export async function registerAction(mgmtNo: string, serial: string, orderNo: string): Promise<RegisterResult | "signed_out"> {
  const customer = await findCustomer(await token());
  return customer ? registerProduct(customer.customerId, mgmtNo, serial, orderNo) : "signed_out";
}

/** お問い合わせできる個体。製品シリアルが合うか、登録した本人・古いシールの方・前にお問い合わせした方だけ */
const inquiryUnit = async (customerId: number, mgmtNo: string, serial: string | null) =>
  serial !== null ? productUnitId(mgmtNo, serial) : ((await myUnitId(customerId, mgmtNo)) ?? (await inquiryUnitId(customerId, mgmtNo)) ?? (await oldLabelUnitId(mgmtNo)));

/** ログイン中のお客様の、この製品についてのやり取り。見られなければ null */
export async function inquiryAction(mgmtNo: string, serial: string | null): Promise<InquiryMessage[] | null> {
  const customer = await findCustomer(await token());
  const unitId = customer && (await inquiryUnit(customer.customerId, mgmtNo, serial));
  return customer && unitId ? myInquiry(customer.customerId, unitId) : null;
}

export async function postInquiryAction(mgmtNo: string, serial: string | null, text: string): Promise<Result> {
  const customer = await findCustomer(await token());
  if (!customer) return EXPIRED;
  const unitId = await inquiryUnit(customer.customerId, mgmtNo, serial);
  if (unitId === null) return NO_UNIT;
  const r = await postInquiry(customer.customerId, unitId, text);
  // 返信の下書きをローカルLLMに頼む（準備ができていなければ何もしない。送るのは人）
  if (r.conversationId) await enqueueReplyDraft({ kind: "system" }, r.conversationId).catch(() => null);
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}

/** ログイン中のお客様の、この製品の修理。refusal が null なら申し込める */
export type RepairView = { repair: MyRepair | null; refusal: string | null; address: ReturnAddress | null };

/** ログイン中のお客様と、その人が見られる個体で動かす */
async function forUnit(mgmtNo: string, serial: string | null, act: (customerId: number, unitId: number) => Promise<{ ok: boolean; message: string }>): Promise<Result> {
  const customer = await findCustomer(await token());
  if (!customer) return EXPIRED;
  const unitId = await inquiryUnit(customer.customerId, mgmtNo, serial);
  if (unitId === null) return NO_UNIT;
  const r = await act(customer.customerId, unitId);
  return r.ok ? { ok: true } : { ok: false, message: r.message };
}

export async function repairAction(mgmtNo: string, serial: string | null): Promise<RepairView> {
  const customer = await findCustomer(await token());
  const unitId = customer && (await inquiryUnit(customer.customerId, mgmtNo, serial));
  if (!customer || !unitId) return { repair: null, refusal: "ページを開き直してください。", address: null };
  const id = customer.customerId;
  const [repair, refusal, addresses] = await Promise.all([myRepair(id, unitId), repairRefusal(id, unitId), returnAddresses([id])]);
  return { repair, refusal, address: addresses.get(id) ?? null };
}

/** 修理した製品の返送先 */
export async function saveAddressAction(mgmtNo: string, serial: string | null, address: ReturnAddress): Promise<Result> {
  return forUnit(mgmtNo, serial, (customerId, unitId) => saveReturnAddress(customerId, unitId, address));
}

/** 修理の申し込み。くわしい様子は、お問い合わせの会話に入れる（個人情報の区画に暗号化して置く） */
export async function requestRepairAction(mgmtNo: string, serial: string | null, symptom: string, text: string): Promise<Result> {
  return forUnit(mgmtNo, serial, async (customerId, unitId) => {
    if (!SYMPTOMS.some((s) => s === symptom)) return { ok: false, message: "症状を選んでください。" };
    if (typeof text !== "string" || text.trim() === "") return { ok: false, message: "くわしい様子を書いてください。" };
    const refusal = await repairRefusal(customerId, unitId);
    if (refusal) return { ok: false, message: refusal };
    const m = await postInquiry(customerId, unitId, `【修理のお申し込み】${symptom}\n${text}`);
    return m.conversationId ? requestRepair(customerId, unitId, symptom, m.conversationId) : m;
  });
}

export async function answerEstimateAction(mgmtNo: string, serial: string | null, agree: boolean, seenAmount: number): Promise<Result> {
  return forUnit(mgmtNo, serial, (customerId, unitId) => answerEstimate(customerId, unitId, agree === true, seenAmount));
}

export async function cancelRepairAction(mgmtNo: string, serial: string | null): Promise<Result> {
  return forUnit(mgmtNo, serial, cancelMyRepair);
}

export async function signOutAction(): Promise<void> {
  await logoutCustomer(await token());
  (await cookies()).delete({ name: COOKIE, path: "/r" });
}
