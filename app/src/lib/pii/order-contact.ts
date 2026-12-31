import "server-only";
import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { decryptPii, encryptPii, hashPii } from "@/lib/pii/crypto";
import { parseCustomerEmail } from "@/lib/pii/customer-login-calc";
import { piiKeys, piiQuery, piiReady, withPiiActor } from "@/lib/pii/db";

// 直販の注文とお客様のメールアドレスの結びつき（仕様書 F16）。
//   ・アドレスは pii.customer_profiles に暗号化して置く（同じアドレスのお客様がいれば、その人に結びつける）
//   ・進み具合のページの鍵は、アドレスを入れたときに作る。アドレスを直したら作り直し、前のリンクは使えなくする
//   ・アドレスと鍵は、ログ・エラーの文・監査ログに出さない
// 呼ぶ側（app/direct/）で requireManager を先に通す

type R = { ok: boolean; message: string };
export const orderTokenHash = (token: string) => createHash("sha256").update("order:").update(token).digest();

async function dropUnused(c: PoolClient, customerId: number): Promise<void> {
  // まちがえて入れたアドレスを残さない（ほかの注文・同意・会話がある人は残す）
  const r = await c.query(
    `UPDATE core.customers SET erased_at = now()
      WHERE id = $1 AND erased_at IS NULL
        AND EXISTS (SELECT 1 FROM pii.customer_profiles WHERE customer_id = $1 AND privacy_agreed_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM pii.order_contacts WHERE customer_id = $1)
        AND NOT EXISTS (SELECT 1 FROM core.conversations WHERE customer_id = $1)
        AND NOT EXISTS (SELECT 1 FROM core.repair_tickets WHERE customer_id = $1)
        AND NOT EXISTS (SELECT 1 FROM core.product_registrations WHERE customer_id = $1)`,
    [customerId],
  );
  if (r.rowCount) await c.query(`DELETE FROM pii.customer_profiles WHERE customer_id = $1`, [customerId]);
}

/** 注文にお客様のメールアドレスを入れる・直す */
export async function saveOrderEmail(actorId: number, orderId: number, rawEmail: unknown): Promise<R> {
  const email = parseCustomerEmail(rawEmail);
  if (!email) return { ok: false, message: "メールアドレスの形を確かめてください。" };
  if (!piiReady()) return { ok: false, message: "個人情報の窓口が使えないので、メールアドレスを保存できません。" };
  const keys = piiKeys();
  const hash = hashPii(keys, email);
  return withPiiActor({ kind: "user", userId: actorId }, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('customer:' || $1))`, [hash.toString("hex")]); // 同じ人の記録を2つ作らない（customer-login と同じ）
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('order-contact:' || $1))`, [orderId]);
    const [o] = (await c.query(`SELECT 1 FROM core.orders WHERE id = $1 AND channel = 'direct' AND status NOT IN ('cancelled', 'returned')`, [orderId])).rows;
    if (!o) return { ok: false, message: "直販の注文が見つからないか、取り消した注文です。" };
    let [cust] = (await c.query<{ id: number }>(`SELECT customer_id AS id FROM pii.customer_profiles WHERE email_hash = $1 ORDER BY customer_id LIMIT 1`, [hash])).rows;
    if (!cust) {
      [cust] = (await c.query<{ id: number }>(`INSERT INTO core.customers (is_corporate) VALUES (false) RETURNING id`)).rows;
      await c.query(`INSERT INTO pii.customer_profiles (customer_id, email_enc, email_hash) VALUES ($1, $2, $3)`, [cust.id, encryptPii(keys, email), hash]);
    }
    const [before] = (await c.query<{ id: number }>(`SELECT customer_id AS id FROM pii.order_contacts WHERE order_id = $1`, [orderId])).rows;
    if (before && Number(before.id) === Number(cust.id)) return { ok: true, message: "同じメールアドレスが入っています。" };
    const token = randomBytes(32).toString("base64url");
    await c.query(
      `INSERT INTO pii.order_contacts (order_id, customer_id, token_hash, token_enc) VALUES ($1, $2, $3, $4)
       ON CONFLICT (order_id) DO UPDATE SET customer_id = $2, token_hash = $3, token_enc = $4`,
      [orderId, cust.id, orderTokenHash(token), encryptPii(keys, token)],
    );
    if (before) await dropUnused(c, before.id);
    return { ok: true, message: before ? "メールアドレスを直しました。前に送ったリンクは使えなくなりました。" : "メールアドレスを保存しました。" };
  });
}

/** 注文のメールアドレスと、ページの鍵。入っていなければ null */
export async function getOrderContact(orderId: number): Promise<{ customerId: number; email: string; token: string } | null> {
  if (!piiReady()) return null;
  const [r] = await piiQuery<{ customerId: number; email: Buffer | null; token: Buffer }>(
    `SELECT c.customer_id AS "customerId", p.email_enc AS email, c.token_enc AS token
       FROM pii.order_contacts c JOIN pii.customer_profiles p ON p.customer_id = c.customer_id WHERE c.order_id = $1`,
    [orderId],
  );
  const email = r && decryptPii(piiKeys(), r.email);
  const token = r && decryptPii(piiKeys(), r.token);
  return email && token ? { customerId: Number(r.customerId), email, token } : null;
}
