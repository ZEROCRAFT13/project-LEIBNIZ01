"use server";

import { cookies } from "next/headers";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { inboxAddressesFromEnv } from "@/lib/pii/inbox-calc";
import { findCustomer, logoutCustomer, requestCode, verifyCode } from "@/lib/pii/customer-login";
import { productDetail, productUnitId, type ProductDetail } from "@/lib/product-page";
import { registerProduct, registrationOpen, type RegisterResult } from "@/lib/registration";

// お客様が使う処理。社内のログインとは別で、管理番号と製品シリアルの両方が合うときだけ動く（lib/product-page）。
// 製品シリアル・アドレス・確認コードは URL に入れず、ここに本文で送る（アクセスの記録に残さない）。
// 登録する人は、Cookie のログインからだけ決める（画面から来た値を使わない）。

const COOKIE = "zb_customer";
const token = async () => (await cookies()).get(COOKIE)?.value;
type Result = { ok: true } | { ok: false; message: string };
const REFUSED: Result = { ok: false, message: "いまは製品登録を受け付けていません。ページを開き直してください。" };

export type CustomerView = ProductDetail & { signedIn: boolean };

export async function lookUpProduct(mgmtNo: string, serial: string): Promise<CustomerView | null> {
  const d = await productDetail(mgmtNo, serial);
  return d && { ...d, signedIn: d.registration !== null && (await findCustomer(await token())) !== null };
}

export async function sendCodeAction(mgmtNo: string, serial: string, email: string): Promise<Result> {
  const unitId = (await registrationOpen()) ? await productUnitId(mgmtNo, serial) : null;
  if (unitId === null) return REFUSED;
  const config = gmailConfigFromEnv();
  return requestCode(unitId, email, { config, inboxAddresses: inboxAddressesFromEnv(process.env, config?.domain) });
}

export async function verifyCodeAction(mgmtNo: string, serial: string, email: string, code: string, agreed: boolean): Promise<Result> {
  if (!(await registrationOpen()) || (await productUnitId(mgmtNo, serial)) === null) return REFUSED;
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
