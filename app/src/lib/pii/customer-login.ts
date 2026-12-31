import "server-only";
import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";
import { customerBrandName } from "@/lib/brand";
import { getGmailConnection, getGmailAccess } from "@/lib/gmail/connection";
import { gmailGet, gmailSend, type Fetch, type GmailConfig } from "@/lib/gmail/client";
import { decryptPii, encryptPii, hashPii, type PiiKeys } from "@/lib/pii/crypto";
import { CODE_ATTEMPTS, CODE_MINUTES, codeMail, parseCode, parseCustomerEmail, SEND_LIMITS, SESSION_DAYS } from "@/lib/pii/customer-login-calc";
import { piiKeys, piiQuery, piiReady, withPiiActor } from "@/lib/pii/db";
import { buildReplyMime, canSendAs, newMessageId } from "@/lib/pii/reply-calc";

// お客様の本人確認（仕様書 F4）。メールに届く6桁のコードで確かめ、お客様用のログインを作る。
//   ・確認コードのメールは、CLAUDE.md ルール4の例外（代表が承認した定型文だけを自動で送る）
//   ・頼めるのは、製品シリアルが合った個体のページからだけ（呼ぶ側で確かめて unitId を渡す）。回数にも上限がある
//   ・アドレス・コード・鍵は、ログ・エラーの文・監査ログに出さない

const SYSTEM = { kind: "system" } as const;
type Result = { ok: true } | { ok: false; message: string };
export type MailDeps = { config: GmailConfig | null; inboxAddresses: string[] | null; f?: Fetch; code?: string };

const codeHash = (keys: PiiKeys, emailHash: Buffer, code: string) =>
  createHmac("sha256", keys.hash).update("customer-code:").update(emailHash).update(code).digest();
const tokenHash = (token: string) => createHash("sha256").update(token).digest();

/** 確認コードのメールを送れる環境か（個人情報の窓口と、送信を許した Gmail） */
export async function customerLoginReady(config: GmailConfig | null): Promise<boolean> {
  return Boolean(config) && piiReady() && Boolean((await getGmailConnection())?.canSend);
}

/** 確認コードを作ってメールで送る */
export async function requestCode(unitId: number, rawEmail: unknown, deps: MailDeps): Promise<Result> {
  const email = parseCustomerEmail(rawEmail);
  if (!email) return { ok: false, message: "メールアドレスの形を確かめてください。" };
  const { config, inboxAddresses } = deps;
  const f = deps.f ?? fetch;
  const failed = { ok: false as const, message: "確認コードを送れませんでした。時間をおいて、もう一度お試しください。" };
  const conn = config && piiReady() && (await getGmailConnection());
  if (!config || !conn || !conn.canSend) return failed;
  const from = inboxAddresses?.[0] ?? conn.email;

  const keys = piiKeys();
  const emailHash = hashPii(keys, email);
  const code = deps.code ?? String(randomInt(1_000_000)).padStart(6, "0");
  const made = await withPiiActor(SYSTEM, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('customer_codes'))`); // 同時に頼まれても上限を超えない
    await c.query(`DELETE FROM pii.customer_codes WHERE created_at < now() - interval '7 days'`);
    const [n] = (
      await c.query<{ recent: boolean; email: number; unit: number; all: number }>(
        `SELECT coalesce(bool_or(email_hash = $1 AND created_at > now() - make_interval(secs => $3)), false) AS recent,
                count(*) FILTER (WHERE email_hash = $1 AND created_at > now() - interval '1 hour') AS email,
                count(*) FILTER (WHERE unit_id = $2) AS unit,
                count(*) FILTER (WHERE created_at > now() - interval '1 hour') AS "all"
           FROM pii.customer_codes WHERE created_at > now() - interval '1 day'`,
        [emailHash, unitId, SEND_LIMITS.waitSeconds],
      )
    ).rows;
    if (n.recent) return { limited: "確認コードは送ったばかりです。1分ほど待ってから、もう一度お試しください。" };
    if (n.email >= SEND_LIMITS.emailPerHour || n.unit >= SEND_LIMITS.unitPerDay || n.all >= SEND_LIMITS.allPerHour) {
      return { limited: "確認コードを送れる回数を超えました。時間をおいて、もう一度お試しください。" };
    }
    // 新しいコードを出したら、前のコードは使えなくする
    await c.query(`UPDATE pii.customer_codes SET expires_at = greatest(now(), created_at + interval '1 microsecond') WHERE email_hash = $1 AND used_at IS NULL AND expires_at > now()`, [emailHash]);
    const r = await c.query<{ id: number }>(
      `INSERT INTO pii.customer_codes (email_hash, unit_id, code_hash, expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4)) RETURNING id`,
      [emailHash, unitId, codeHash(keys, emailHash, code), CODE_MINUTES],
    );
    return { id: r.rows[0].id };
  });
  if (made.limited !== undefined) return { ok: false, message: made.limited };

  // 送れなかったコードも行は残す（送れない間に、何度も頼まれ続けないように回数に数える）
  try {
    const access = await getGmailAccess(config, SYSTEM, f);
    if (!access.ok) return failed;
    if (!canSendAs(await gmailGet(access.accessToken, "/settings/sendAs", {}, f), from)) return failed;
    const now = new Date();
    const mail = codeMail(customerBrandName(), code);
    const raw = buildReplyMime({
      from,
      to: email,
      subject: mail.subject,
      messageId: newMessageId(config.domain, randomBytes(12).toString("hex"), now),
      inReplyTo: null,
      references: null,
      date: now,
      body: mail.body,
    });
    const sent = await gmailSend(access.accessToken, raw, null, f);
    return sent.sent ? { ok: true } : failed;
  } catch {
    return failed; // エラーの中身（アドレスが入るかもしれない）は出さない
  }
}

/** 確認コードを確かめ、合えばお客様用のログインを作る。初めてのアドレスなら、お客様の記録も作る */
export async function verifyCode(rawEmail: unknown, rawCode: unknown, agreed: boolean): Promise<{ ok: true; token: string; expiresAt: Date; customerId: number } | { ok: false; message: string }> {
  if (!agreed) return { ok: false, message: "個人情報の取り扱いへの同意が要ります。" };
  const wrong = { ok: false as const, message: "確認コードが合わないか、期限が切れています。もう一度確かめるか、新しいコードを送ってください。" };
  const email = parseCustomerEmail(rawEmail);
  const code = parseCode(rawCode);
  if (!email || !code) return wrong;
  const keys = piiKeys();
  const emailHash = hashPii(keys, email);
  return withPiiActor(SYSTEM, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('customer:' || $1))`, [emailHash.toString("hex")]); // 同じ人の記録を2つ作らない
    const [row] = (
      await c.query<{ id: number; hash: Buffer }>(
        `SELECT id, code_hash AS hash FROM pii.customer_codes
          WHERE email_hash = $1 AND used_at IS NULL AND expires_at > now() AND attempts < $2 ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [emailHash, CODE_ATTEMPTS],
      )
    ).rows;
    if (!row) return wrong;
    const ok = row.hash.equals(codeHash(keys, emailHash, code));
    await c.query(`UPDATE pii.customer_codes SET attempts = attempts + 1, used_at = CASE WHEN $2 THEN now() END WHERE id = $1`, [row.id, ok]);
    if (!ok) return wrong;

    let [cust] = (await c.query<{ id: number }>(`SELECT customer_id AS id FROM pii.customer_profiles WHERE email_hash = $1 ORDER BY customer_id LIMIT 1`, [emailHash])).rows;
    if (!cust) {
      [cust] = (await c.query<{ id: number }>(`INSERT INTO core.customers (is_corporate) VALUES (false) RETURNING id`)).rows;
      await c.query(`INSERT INTO pii.customer_profiles (customer_id, email_enc, email_hash) VALUES ($1, $2, $3)`, [cust.id, encryptPii(keys, email), emailHash]);
    }
    await c.query(`UPDATE pii.customer_profiles SET privacy_agreed_at = coalesce(privacy_agreed_at, now()) WHERE customer_id = $1`, [cust.id]);
    const token = randomBytes(32).toString("base64url");
    const [s] = (
      await c.query<{ expires_at: Date }>(
        `INSERT INTO pii.customer_sessions (token_hash, customer_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3)) RETURNING expires_at`,
        [tokenHash(token), cust.id, SESSION_DAYS],
      )
    ).rows;
    return { ok: true as const, token, expiresAt: s.expires_at, customerId: cust.id };
  });
}

/** ログイン中のお客様。鍵がない・期限切れ・ログアウト済みなら null */
export async function findCustomer(token: string | undefined): Promise<{ customerId: number } | null> {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token) || !piiReady()) return null;
  const [r] = await piiQuery<{ customerId: number }>(
    `SELECT customer_id AS "customerId" FROM pii.customer_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()`,
    [tokenHash(token)],
  );
  return r ?? null;
}

export async function logoutCustomer(token: string | undefined): Promise<void> {
  if (!token) return;
  await withPiiActor(SYSTEM, (c) => c.query(`UPDATE pii.customer_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [tokenHash(token)]));
}

/** お客様のメールアドレス（製品登録の申し込みを確かめる画面用。呼ぶ側で requireInbox を先に通す） */
export async function customerEmails(customerIds: number[]): Promise<Map<number, string>> {
  if (customerIds.length === 0 || !piiReady()) return new Map();
  const keys = piiKeys();
  const rows = await piiQuery<{ id: number; email: Buffer | null }>(`SELECT customer_id AS id, email_enc AS email FROM pii.customer_profiles WHERE customer_id = ANY($1)`, [customerIds]);
  return new Map(rows.flatMap((r) => {
    const email = decryptPii(keys, r.email);
    return email ? [[r.id, email] as const] : [];
  }));
}
