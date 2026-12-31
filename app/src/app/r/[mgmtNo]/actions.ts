"use server";

import { cookies } from "next/headers";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { inboxAddressesFromEnv } from "@/lib/pii/inbox-calc";
import { findCustomer, logoutCustomer, requestCode, verifyCode } from "@/lib/pii/customer-login";
import { productUnitId, unitDetail, type ProductDetail } from "@/lib/product-page";
import { registerProduct, registrationOpen, type RegisterResult } from "@/lib/registration";
import { myStatus, myUnitId, oldLabelUnitId, requestRegistration, type MyStatus } from "@/lib/registration-requests";

// お客様が使う処理。社内のログインとは別で、管理番号と製品シリアルの両方が合うときだけ動く（lib/product-page）。
// 製品シリアルなし（serial が null）で動くのは、古いシールの個体の申し込みと、登録した本人が中身を見るときだけ。
// 製品シリアル・アドレス・確認コードは URL に入れず、ここに本文で送る（アクセスの記録に残さない）。
// 登録する人は、Cookie のログインからだけ決める（画面から来た値を使わない）。

const COOKIE = "zb_customer";
const token = async () => (await cookies()).get(COOKIE)?.value;
type Result = { ok: true } | { ok: false; message: string };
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

export async function signOutAction(): Promise<void> {
  await logoutCustomer(await token());
  (await cookies()).delete({ name: COOKIE, path: "/r" });
}
