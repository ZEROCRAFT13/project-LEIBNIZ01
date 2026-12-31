import "server-only";
import { customerBrandName } from "@/lib/brand";
import { isMgmtNo } from "@/lib/codes";
import { query, type Actor } from "@/lib/db";
import { isPlaceholderUrl, labelUrl } from "@/lib/label-calc";
import { decryptPii, encryptPii } from "@/lib/pii/crypto";
import { mailToCustomer, type MailDeps } from "@/lib/pii/customer-mail";
import { INQUIRY_LIMITS, INQUIRY_SUBJECT, noticeMail, parseInquiry } from "@/lib/pii/page-inquiry-calc";
import { piiKeys, piiQuery, withPiiActor } from "@/lib/pii/db";

// 製品のページ（QR）からのお問い合わせ（仕様書 F2・F4）。受信箱の「製品ページ」に入り、返信は同じページに出る。
//   ・customerId は本人確認の済んだログインから、unitId は製品シリアルの合った個体から、呼ぶ側で決めて渡す
//   ・お客様に見せるのは、その人が書いたものと、人が承認して送った返信だけ（下書き・ほかの人の会話は出さない）
//   ・返信を送るのは人だけ（ルール4）。送ったときに、返信があることだけを知らせるメールも送る（本文は入れない）

const SYSTEM = { kind: "system" } as const;
type R = { ok: boolean; message: string };

export async function postInquiry(customerId: number, unitId: number, raw: unknown): Promise<R & { conversationId?: number }> {
  const text = parseInquiry(raw);
  if (!text) return { ok: false, message: `お問い合わせの内容を、${INQUIRY_LIMITS.chars.toLocaleString("ja-JP")}文字までで書いてください。` };
  const keys = piiKeys();
  return withPiiActor(SYSTEM, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('page-inquiry:' || $1))`, [customerId]); // 続けて送られても上限を超えない・会話を2つ作らない
    const [n] = (
      await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM core.messages m JOIN core.conversations cv ON cv.id = m.conversation_id
          WHERE cv.channel = 'page' AND cv.customer_id = $1 AND m.direction = 'in' AND m.created_at > now() - interval '1 day'`,
        [customerId],
      )
    ).rows;
    if (n.n >= INQUIRY_LIMITS.perDay) return { ok: false, message: "今日はこれ以上送れません。明日、もう一度お試しください。" };
    let [cv] = (await c.query<{ id: number }>(`SELECT id FROM core.conversations WHERE channel = 'page' AND customer_id = $1 AND unit_id = $2 FOR UPDATE`, [customerId, unitId])).rows;
    if (!cv) {
      [cv] = (
        await c.query<{ id: number }>(
          `INSERT INTO core.conversations (channel, external_thread_id, customer_id, unit_id, order_id)
           VALUES ('page', 'page:' || $2::bigint || ':' || $1::bigint, $1, $2,
                   (SELECT order_id FROM core.product_registrations WHERE unit_id = $2 AND customer_id = $1 AND verification IN ('verified', 'not_required'))) RETURNING id`,
          [customerId, unitId],
        )
      ).rows;
      await c.query(
        `INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash)
         SELECT $1, $2, email_enc, email_hash FROM pii.customer_profiles WHERE customer_id = $3`,
        [cv.id, encryptPii(keys, INQUIRY_SUBJECT), customerId],
      );
    }
    const [m] = (await c.query<{ id: number }>(`INSERT INTO core.messages (conversation_id, direction, author_kind, status) VALUES ($1, 'in', 'customer', 'received') RETURNING id`, [cv.id])).rows;
    await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.id, encryptPii(keys, text)]);
    // 返信済み・対応済みでも、続きが届いたら返信待ちに戻す（人が迷惑メールにしたものは、そのまま）
    await c.query(`UPDATE core.conversations SET last_inbound_at = now(), status = CASE WHEN status = 'spam' THEN status ELSE 'needs_reply' END WHERE id = $1`, [cv.id]);
    return { ok: true, message: "送りました。", conversationId: Number(cv.id) };
  });
}

export type InquiryMessage = { id: number; mine: boolean; at: string; text: string };

/** この人の、この個体についてのやり取り（古い順に、新しい100件まで） */
export async function myInquiry(customerId: number, unitId: number): Promise<InquiryMessage[]> {
  const rows = await query<{ id: number; direction: "in" | "out"; at: Date }>(
    `SELECT * FROM (
       SELECT m.id, m.direction, coalesce(m.sent_at, m.created_at) AS at FROM core.messages m JOIN core.conversations cv ON cv.id = m.conversation_id
        WHERE cv.channel = 'page' AND cv.customer_id = $1 AND cv.unit_id = $2 AND m.status IN ('received', 'sent')
        ORDER BY at DESC, m.id DESC LIMIT 100) x ORDER BY at, id`,
    [customerId, unitId],
  );
  if (rows.length === 0) return [];
  const keys = piiKeys();
  const bodies = await piiQuery<{ id: number; body: Buffer }>(`SELECT message_id AS id, body_enc AS body FROM pii.message_bodies WHERE message_id = ANY($1)`, [rows.map((r) => r.id)]);
  const body = new Map(bodies.map((b) => [Number(b.id), b.body]));
  return rows.map((r) => ({ id: Number(r.id), mine: r.direction === "in", at: r.at.toISOString(), text: decryptPii(keys, body.get(Number(r.id))) ?? "" }));
}

/** 前にお問い合わせした個体（お知らせのメールのリンクには、製品シリアルが入っていないため）。なければ null */
export async function inquiryUnitId(customerId: number, rawMgmtNo: unknown): Promise<number | null> {
  const no = typeof rawMgmtNo === "string" ? rawMgmtNo.toUpperCase() : "";
  if (!isMgmtNo(no)) return null;
  const [u] = await query<{ id: number }>(
    `SELECT u.id FROM core.units u JOIN core.conversations cv ON cv.unit_id = u.id WHERE u.mgmt_no = $2 AND cv.channel = 'page' AND cv.customer_id = $1`,
    [customerId, no],
  );
  return u?.id ?? null;
}

/** 承認して送る：下書きをページに出し、返信があることをメールで知らせる。押した人が承認した人になる */
export async function sendPageReply(actor: Actor, conversationId: number, deps: MailDeps, publicUrl: string | undefined = process.env.ZB_PUBLIC_URL): Promise<R> {
  if (actor.kind !== "user") return { ok: false, message: "送るのは人だけです。" };
  const done = await withPiiActor(actor, async (c) => {
    const [cv] = (
      await c.query<{ mgmt_no: string; email: Buffer | null }>(
        `SELECT u.mgmt_no, p.email_enc AS email FROM core.conversations cv JOIN core.units u ON u.id = cv.unit_id
           LEFT JOIN pii.customer_profiles p ON p.customer_id = cv.customer_id WHERE cv.id = $1 AND cv.channel = 'page' FOR UPDATE OF cv`,
        [conversationId],
      )
    ).rows;
    if (!cv) return null;
    const r = await c.query(
      `UPDATE core.messages SET status = 'sent', approved_by = $2, approved_at = now(), sent_by = $2, sent_at = now(), send_error = NULL
        WHERE conversation_id = $1 AND direction = 'out' AND status = 'draft'`,
      [conversationId, actor.userId],
    );
    if (r.rowCount !== 1) return null;
    await c.query(`UPDATE core.conversations SET status = 'waiting_customer', reply_due_at = NULL, last_outbound_at = now() WHERE id = $1 AND status <> 'spam'`, [conversationId]);
    return cv;
  });
  if (!done) return { ok: false, message: "送る返信の下書きがありません。画面を読み直してください。" };
  const to = decryptPii(piiKeys(), done.email);
  const mailed = to !== null && !isPlaceholderUrl(publicUrl) && (await mailToCustomer(actor, deps, to, noticeMail(customerBrandName(), labelUrl(publicUrl, done.mgmt_no))));
  return { ok: true, message: mailed ? "お客様のページに出し、メールでお知らせしました。" : "お客様のページに出しました。お知らせのメールは送れませんでした（返信は、お客様がページを開くと見られます）。" };
}
