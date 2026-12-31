import { randomBytes } from "node:crypto";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { requestCode, verifyCode } from "@/lib/pii/customer-login";
import { endPiiPool } from "@/lib/pii/db";
import { getOrderContact, saveOrderEmail } from "@/lib/pii/order-contact";

// 画面のテスト用：お客様のログインを、本物と同じ手順（コードを送る → 確かめる）で作り、Cookie に入れる鍵を返す。
// Google と Gmail はまねるので、メールは送らない。アプリからは使わない
export async function customerTokenForTest(ownerId: number, unitId: number, email: string): Promise<string> {
  const from = "support@zerobit.example";
  const config = gmailConfigFromEnv({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "cs", GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"), AUTH_ALLOWED_DOMAIN: "zerobit.example" })!;
  const f = (async () =>
    new Response(JSON.stringify({ access_token: "AT", id: "5e00000000000001", sendAs: [{ sendAsEmail: from, verificationStatus: "accepted" }] }))) as unknown as typeof fetch;
  await saveGmailConnection(ownerId, config, "RT", from, true);
  const sent = await requestCode(unitId, email, { config, inboxAddresses: [from], f, code: "123456" });
  const r = sent.ok ? await verifyCode(email, "123456", true) : sent;
  await endPiiPool();
  if (!r.ok) throw new Error(r.message);
  return r.token;
}

/** 画面のテスト用：注文にアドレスを入れ、進み具合のページの鍵を返す */
export async function orderTokenForTest(ownerId: number, orderId: number, email: string): Promise<string> {
  await saveOrderEmail(ownerId, orderId, email);
  const c = await getOrderContact(orderId);
  await endPiiPool();
  if (!c) throw new Error("鍵がありません");
  return c.token;
}
