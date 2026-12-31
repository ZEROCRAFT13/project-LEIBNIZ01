import "server-only";
import { randomBytes } from "node:crypto";
import { query, type Actor } from "@/lib/db";
import { GmailError, gmailGet, gmailSend, type Fetch, type GmailConfig } from "@/lib/gmail/client";
import { getGmailAccess } from "@/lib/gmail/connection";
import { decryptPii, encryptPii } from "@/lib/pii/crypto";
import { piiKeys, withPiiActor } from "@/lib/pii/db";
import { LINE_OUT_MAX_CHARS, type LineConfig } from "@/lib/line/calc";
import { sendLineReply } from "@/lib/pii/line-reply";
import { sendPageReply } from "@/lib/pii/page-inquiry";
import { getSignatures } from "@/lib/inbox-settings";
import { buildReplyMime, canSendAs, metadataHeaders, newMessageId, normalizeReplyBody, replySubject, replyTarget, threadHeaders, withSignature } from "@/lib/pii/reply-calc";

// 受信箱（F2）の返信。下書きを書き、人が「承認して送る」を押したときだけ Gmail で送る（ルール4）。
//   ・Gmail は受け取ったアドレスから、同じスレッドに返す。Amazon の購入者メッセージは、通知メールの中継アドレスへ登録アドレスから返す
//   ・製品・注文のページは page-inquiry.ts、LINE は line-reply.ts が送る
//   ・送るメールの Message-ID を先に決めて残す。送れたか分からないまま止まったら、次に押したときに Gmail で探してから送る（二重に送らない）
//   ・本文・件名・相手は個人情報。ログ・エラーの文・監査ログに出さない（本文は pii.message_bodies に暗号化して置く）

type Result = { ok: boolean; message: string };

const userOf = (actor: Actor) => (actor.kind === "user" ? actor.userId : null);

/** 返信の下書きを保存する（新しく作る・書き直す）。外には何も送らない */
export async function saveReplyDraft(actor: Actor, conversationId: number, text: unknown): Promise<Result> {
  const body = normalizeReplyBody(text);
  if (!body) return { ok: false, message: "返信の本文を入れてください（1万文字まで）。" };
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return { ok: false, message: "会話が見つかりません。" };
  const keys = piiKeys();
  return withPiiActor(actor, async (c) => {
    const [conv] = (await c.query<{ channel: string }>(`SELECT channel FROM core.conversations WHERE id = $1 FOR UPDATE`, [conversationId])).rows;
    if (!conv) return { ok: false, message: "会話が見つかりません。" };
    if (conv.channel === "line" && body.length > LINE_OUT_MAX_CHARS) return { ok: false, message: `LINE で一度に送れるのは${LINE_OUT_MAX_CHARS.toLocaleString("ja-JP")}文字までです。` };
    const [open] = (
      await c.query<{ id: number; status: string }>(
        `SELECT id, status FROM core.messages WHERE conversation_id = $1 AND direction = 'out' AND status IN ('draft', 'approved')`,
        [conversationId],
      )
    ).rows;
    if (open?.status === "approved") return { ok: false, message: "送る途中の返信があります。「送る」をもう一度押して、送り終えてください。" };
    if (open) {
      await c.query(`UPDATE pii.message_bodies SET body_enc = $2 WHERE message_id = $1`, [open.id, encryptPii(keys, body)]);
      await c.query(`UPDATE core.messages SET send_error = NULL WHERE id = $1`, [open.id]);
    } else {
      const m = await c.query<{ id: number }>(
        `INSERT INTO core.messages (conversation_id, direction, author_kind, status) VALUES ($1, 'out', 'staff', 'draft') RETURNING id`,
        [conversationId],
      );
      await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.rows[0].id, encryptPii(keys, body)]);
    }
    return { ok: true, message: "下書きを保存しました（まだ送っていません）。" };
  });
}

/** 返信の下書きを破棄する */
export async function discardReplyDraft(actor: Actor, conversationId: number): Promise<Result> {
  return withPiiActor(actor, async (c) => {
    const r = await c.query(
      `UPDATE core.messages SET status = 'discarded' WHERE conversation_id = $1 AND direction = 'out' AND status = 'draft'`,
      [conversationId],
    );
    return r.rowCount ? { ok: true, message: "下書きを破棄しました。" } : { ok: false, message: "破棄できる下書きがありません。" };
  });
}

/**
 * 承認して送る。押した人が承認した人（approved_by）になる。
 * 受信箱のアドレス（GMAIL_INBOX_TO）から、Gmail の「送信元」に入っているときだけ送る
 */
export async function sendReply(
  actor: Actor,
  conversationId: number,
  deps: { config: GmailConfig | null; inboxAddresses: string[] | null; f?: Fetch; now?: Date; random?: string; line?: LineConfig | null },
): Promise<Result> {
  const userId = userOf(actor);
  if (!userId) return { ok: false, message: "送るのは人だけです。" };
  const [ch] = await query<{ channel: string }>(`SELECT channel FROM core.conversations WHERE id = $1`, [conversationId]);
  if (ch?.channel === "page") return sendPageReply(actor, conversationId, deps); // ページに出す（Gmail では送らない）
  if (ch?.channel === "line") return sendLineReply(actor, conversationId, deps);
  const f = deps.f ?? fetch;
  const now = deps.now ?? new Date();
  const { config, inboxAddresses } = deps;
  if (!config || !inboxAddresses) return { ok: false, message: "この環境では受信箱から送れません（本番だけ）。" };
  const keys = piiKeys();

  // 1. 送るものをそろえる（会話・返信の下書き・最後に届いたメール）
  const [d] = await withPiiActor(actor, async (c) =>
    (
      await c.query<{
        channel: string;
        mailbox: string | null;
        thread: string;
        subject_enc: Buffer | null;
        reply_id: number | null;
        reply_status: string | null;
        body_enc: Buffer | null;
        last_in: string | null;
      }>(
        `SELECT cv.channel, cv.mailbox, cv.external_thread_id AS thread, h.subject_enc,
                r.id AS reply_id, r.status AS reply_status, b.body_enc,
                (SELECT external_message_id FROM core.messages i WHERE i.conversation_id = cv.id AND i.direction = 'in'
                  ORDER BY i.created_at DESC, i.id DESC LIMIT 1) AS last_in
           FROM core.conversations cv
           LEFT JOIN pii.conversation_headers h ON h.conversation_id = cv.id
           LEFT JOIN core.messages r ON r.conversation_id = cv.id AND r.direction = 'out' AND r.status IN ('draft', 'approved')
           LEFT JOIN pii.message_bodies b ON b.message_id = r.id
          WHERE cv.id = $1`,
        [conversationId],
      )
    ).rows,
  );
  if (!d) return { ok: false, message: "会話が見つかりません。" };
  if (!d.reply_id || !d.body_enc) return { ok: false, message: "送る返信の下書きがありません。" };
  const mailbox = d.mailbox?.toLowerCase() ?? "";
  if (!inboxAddresses.includes(mailbox)) return { ok: false, message: "この会話のあて先は、受信箱のアドレスではないので送れません。" };
  if (!d.last_in || !/^[0-9a-f]{8,32}$/.test(d.last_in)) return { ok: false, message: "返信するメールが見つかりません。" };
  const draftBody = normalizeReplyBody(decryptPii(keys, d.body_enc));
  if (!draftBody) return { ok: false, message: "返信の本文が読めませんでした。" };
  const signatures = await getSignatures();
  const signature = d.channel === "amazon" ? signatures.amazon : signatures.gmail;
  const replyId = Number(d.reply_id);

  const [conn] = await query<{ can_send: boolean }>(`SELECT can_send FROM core.gmail_connections WHERE status <> 'disconnected'`);
  if (!conn) return { ok: false, message: "Gmail をつないでいません。" };
  if (!conn.can_send) return { ok: false, message: "Gmail に送信の許可がありません。設定 → Gmail で「つなぎ直す」を押し、送信も許可してください。" };
  const access = await getGmailAccess(config, actor, f);
  if (!access.ok) return { ok: false, message: access.error };

  // 2. 署名を付けた本文で承認を残し、送るメールの Message-ID を決める（前に決めてあればそれを使う。送り直しは本文もそのまま）
  const claim = await withPiiActor(actor, async (c) => {
    const [cur] = (
      await c.query<{ status: string; rfc: string | null }>(`SELECT status, rfc822_message_id AS rfc FROM core.messages WHERE id = $1 FOR UPDATE`, [replyId])
    ).rows;
    if (!cur || !["draft", "approved"].includes(cur.status)) return null;
    let finalBody = draftBody;
    if (cur.status === "draft") {
      finalBody = withSignature(draftBody, signature);
      if (finalBody !== draftBody) await c.query(`UPDATE pii.message_bodies SET body_enc = $2 WHERE message_id = $1`, [replyId, encryptPii(keys, finalBody)]);
    }
    const rfc = cur.rfc ?? newMessageId(config.domain, deps.random ?? randomBytes(12).toString("hex"), now);
    await c.query(
      `UPDATE core.messages SET status = 'approved', approved_by = $2, approved_at = now(), rfc822_message_id = $3, send_error = NULL WHERE id = $1`,
      [replyId, userId, rfc],
    );
    return { rfc, wasApproved: cur.status === "approved", body: finalBody };
  });
  if (!claim) return { ok: false, message: "この返信はもう送った・破棄したようです。画面を読み直してください。" };

  const markSent = (gmailId: string) =>
    withPiiActor(actor, async (c) => {
      await c.query(`UPDATE core.messages SET status = 'sent', sent_at = now(), sent_by = $2, external_message_id = $3, send_error = NULL WHERE id = $1`, [
        replyId,
        userId,
        gmailId,
      ]);
      await c.query(
        `UPDATE core.conversations SET status = 'waiting_customer', reply_due_at = NULL, last_outbound_at = now() WHERE id = $1 AND status <> 'spam'`,
        [conversationId],
      );
    });
  // 送っていないと分かっているときは下書きに戻す（書き直せる）。送れたか分からないときは「送る途中」のまま
  const backToDraft = async (message: string) => {
    await withPiiActor(actor, (c) => c.query(`UPDATE core.messages SET status = 'draft', send_error = $2 WHERE id = $1`, [replyId, message.slice(0, 300)]));
    return { ok: false, message: `送れませんでした：${message}` };
  };
  const unknown = async (message: string) => {
    await withPiiActor(actor, (c) => c.query(`UPDATE core.messages SET send_error = $2 WHERE id = $1`, [replyId, message.slice(0, 300)]));
    return { ok: false, message: `${message} もう一度「承認して送る」を押すと、送れていたかを Gmail で確かめてから送ります。` };
  };

  let posted = false; // Gmail に送るのを頼んだか（頼んだあとに止まったら、送れたか分からない）
  try {
    // 3. 前に送りかけていたら、もう送れていないか探す
    if (claim.wasApproved) {
      const found = (await gmailGet(access.accessToken, "/messages", { q: `rfc822msgid:${claim.rfc}`, includeSpamTrash: "true", maxResults: "1" }, f)) as {
        messages?: { id?: unknown }[];
      };
      const id = found.messages?.[0]?.id;
      if (typeof id === "string" && /^[0-9a-f]{8,32}$/.test(id)) {
        await markSent(id);
        return { ok: true, message: "前に押したときに送れていました（二重には送っていません）。" };
      }
    }
    // 4. 返信先・スレッドの見出しを、届いたメールから読む。送信元にあて先のアドレスがあるか確かめる
    const inbound = await gmailGet(access.accessToken, `/messages/${d.last_in}`, { format: "metadata" }, f);
    const h = metadataHeaders(inbound);
    const to = replyTarget(h);
    if (!to) return backToDraft("返信先のアドレスが読めませんでした。");
    if (to.address.endsWith(`@${config.domain}`)) return backToDraft("返信先が会社のアドレスです。");
    const sendAs = await gmailGet(access.accessToken, "/settings/sendAs", {}, f);
    if (!canSendAs(sendAs, mailbox)) return backToDraft(`Gmail の「送信元」に ${mailbox} がありません。Gmail の設定 →「アカウント」→「名前」で追加してください。`);
    const thread = threadHeaders(h);
    const raw = buildReplyMime({
      from: mailbox,
      to: to.address,
      subject: replySubject(decryptPii(keys, d.subject_enc) ?? ""),
      messageId: claim.rfc,
      inReplyTo: thread.inReplyTo,
      references: thread.references,
      date: now,
      body: claim.body,
    });
    // 5. 送る
    posted = true;
    const sent = await gmailSend(access.accessToken, raw, /^[0-9a-f]{8,32}$/.test(d.thread) ? d.thread : null, f);
    if (!sent.sent) return sent.status >= 500 ? unknown(sent.message) : backToDraft(sent.message);
    await markSent(sent.id);
    return { ok: true, message: `${mailbox} から送りました。` };
  } catch (e) {
    const message = e instanceof GmailError ? e.message : "送る途中で止まりました。";
    return posted ? unknown(message) : backToDraft(message);
  }
}
