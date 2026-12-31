import "server-only";
import { query, type Actor } from "@/lib/db";
import { decryptPii } from "@/lib/pii/crypto";
import { piiKeys, piiQuery, piiReady, withPiiActor } from "@/lib/pii/db";
import { SPAM_REASONS } from "@/lib/pii/sales-calc";
import { previewOf, STATUS_ACTIONS, stripQuoted, type ConversationStatus } from "@/lib/pii/inbox-calc";

// 受信箱の画面に出すもの（仕様書 F2）。件名・相手・本文は個人情報の窓口（zb_pii）で読み、ここで復号して画面にだけ渡す。
// ログ・エラーの文・監査ログには出さない。状態（返信待ち・返信済み・対応済み・迷惑メール）は core にあり、アプリ本体が変える。

export type InboxChannel = "amazon" | "gmail" | "line" | "page";
export const INBOX_CHANNELS: InboxChannel[] = ["line", "amazon", "gmail", "page"];

export type InboxCounts = {
  needsReply: Record<InboxChannel, number>;
  overdue: number;
  mailboxes: { mailbox: string | null; needsReply: number; total: number }[];
  spam: number;
};

/** 返信待ちの数（チャネルごと・Gmail のあて先ごと）と、期限切れの数。件名・本文は読まない */
export async function inboxCounts(): Promise<InboxCounts> {
  const [byChannel, byBox] = await Promise.all([
    query<{ channel: InboxChannel; n: number; overdue: number }>(
      `SELECT channel, count(*)::int AS n, count(*) FILTER (WHERE reply_due_at < now())::int AS overdue
         FROM core.conversations WHERE status = 'needs_reply' GROUP BY channel`,
    ),
    query<{ mailbox: string | null; needs_reply: number; total: number; spam: number }>(
      `SELECT mailbox, count(*) FILTER (WHERE status = 'needs_reply')::int AS needs_reply,
              count(*) FILTER (WHERE status <> 'spam')::int AS total, count(*) FILTER (WHERE status = 'spam')::int AS spam
         FROM core.conversations WHERE channel = 'gmail' GROUP BY mailbox ORDER BY mailbox NULLS LAST`,
    ),
  ]);
  const needsReply: Record<InboxChannel, number> = { line: 0, amazon: 0, gmail: 0, page: 0 };
  for (const r of byChannel) needsReply[r.channel] = r.n;
  return {
    needsReply,
    overdue: byChannel.reduce((s, r) => s + r.overdue, 0),
    mailboxes: byBox.filter((b) => b.total > 0).map((b) => ({ mailbox: b.mailbox, needsReply: b.needs_reply, total: b.total })),
    spam: byBox.reduce((s, b) => s + b.spam, 0),
  };
}

export type InboxFilter = { channel: InboxChannel; mailbox: string | null; spam: boolean };

export type InboxRow = {
  id: number;
  channel: InboxChannel;
  mailbox: string | null;
  status: ConversationStatus;
  replyDueAt: Date | null;
  lastAt: Date;
  mgmtNo: string | null;
  orderNo: string | null;
  name: string;
  subject: string;
  preview: string;
  /** 迷惑メールにした理由（決まった言葉）と、だれが決めたか */
  spamReason: string | null;
  spamSource: "human" | "rule" | "ai" | null;
};

type HeaderRow = { conversation_id: number; subject_enc: Buffer | null; counterpart_enc: Buffer | null };

/** 相手の表示名：名前があれば名前、なければアドレス。Amazon は購入者（中継アドレスは出さない） */
function displayName(channel: InboxChannel, counterpart: string | null): string {
  if (channel === "amazon") return "Amazon の購入者";
  if (channel === "line") return /^(.+?)\s*<U[0-9a-f]{32}>$/.exec(counterpart ?? "")?.[1] ?? "LINE のお客様"; // ユーザー ID は出さない
  if (!counterpart) return "（不明）";
  const m = /^(.*?)\s*<([^>]+)>$/.exec(counterpart);
  return m ? m[1] || m[2] : counterpart;
}

/** 一覧（新しい・期限の近い順に100件まで） */
export async function listInbox(filter: InboxFilter): Promise<InboxRow[]> {
  const rows = await query<{
    id: number;
    channel: InboxChannel;
    mailbox: string | null;
    status: ConversationStatus;
    reply_due_at: Date | null;
    last_at: Date;
    mgmt_no: string | null;
    order_no: string | null;
    last_message_id: number | null;
    spam_reason: string | null;
    spam_source: "human" | "rule" | "ai" | null;
  }>(
    `SELECT c.id, c.channel, c.mailbox, c.status, c.reply_due_at, coalesce(c.last_inbound_at, c.created_at) AS last_at, c.spam_reason, c.spam_source,
            u.mgmt_no, o.external_order_no AS order_no, lm.id AS last_message_id
       FROM core.conversations c
       LEFT JOIN core.units u ON u.id = c.unit_id
       LEFT JOIN core.orders o ON o.id = c.order_id
       LEFT JOIN LATERAL (SELECT m.id FROM core.messages m WHERE m.conversation_id = c.id AND m.status IN ('received', 'sent') AND m.author_kind <> 'auto_reply'
                           ORDER BY coalesce(m.sent_at, m.created_at) DESC, m.id DESC LIMIT 1) lm ON true
      WHERE c.channel = $1 AND (c.status = 'spam') = $2 AND ($3::text IS NULL OR c.mailbox = $3)
      ORDER BY (c.status = 'needs_reply') DESC, c.reply_due_at ASC NULLS LAST, coalesce(c.last_inbound_at, c.created_at) DESC
      LIMIT 100`,
    [filter.channel, filter.spam, filter.mailbox],
  );
  if (rows.length === 0) return [];
  const keys = piiKeys();
  const [headers, bodies] = await Promise.all([
    piiQuery<HeaderRow>(`SELECT conversation_id, subject_enc, counterpart_enc FROM pii.conversation_headers WHERE conversation_id = ANY($1)`, [
      rows.map((r) => r.id),
    ]),
    piiQuery<{ message_id: number; body_enc: Buffer }>(`SELECT message_id, body_enc FROM pii.message_bodies WHERE message_id = ANY($1)`, [
      rows.map((r) => r.last_message_id).filter((x): x is number => x !== null),
    ]),
  ]);
  const head = new Map(headers.map((h) => [Number(h.conversation_id), h]));
  const body = new Map(bodies.map((b) => [Number(b.message_id), b.body_enc]));
  return rows.map((r) => {
    const h = head.get(Number(r.id));
    const last = r.last_message_id !== null ? decryptPii(keys, body.get(Number(r.last_message_id))) : null;
    return {
      id: Number(r.id),
      channel: r.channel,
      mailbox: r.mailbox,
      status: r.status,
      replyDueAt: r.reply_due_at,
      lastAt: r.last_at,
      mgmtNo: r.mgmt_no,
      orderNo: r.order_no,
      name: displayName(r.channel, decryptPii(keys, h?.counterpart_enc)),
      subject: decryptPii(keys, h?.subject_enc) ?? "",
      preview: last ? previewOf(last) : "",
      spamReason: r.spam_reason,
      spamSource: r.spam_source,
    };
  });
}

export type InboxMessage = {
  id: number;
  direction: "in" | "out";
  authorKind: string;
  status: string;
  at: Date;
  text: string;
  fullText: string;
};

export type ConversationDetail = {
  id: number;
  channel: InboxChannel;
  mailbox: string | null;
  status: ConversationStatus;
  replyDueAt: Date | null;
  spamReason: string | null;
  spamSource: "human" | "rule" | "ai" | null;
  threadId: string;
  name: string;
  counterpart: string | null;
  subject: string;
  messages: InboxMessage[];
  /** 書きかけの返信（下書き・送る途中）。送った返信は messages に入る */
  draft: { id: number; status: "draft" | "approved"; text: string; sendError: string | null; byAi: boolean } | null;
  unit: { mgmtNo: string; skuCode: string; skuName: string; status: string; warrantyStart: string | null; warrantyEnd: string | null } | null;
  order: { id: number; /** 直販 */ direct: boolean; orderNo: string; isFba: boolean; orderedAt: Date | null; deliveredAt: Date | null; status: string; skus: string[] } | null;
  history: number;
};

/** 1つの会話（メッセージは古い順） */
export async function getConversation(id: number): Promise<ConversationDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [c] = await query<{
    id: number;
    channel: InboxChannel;
    mailbox: string | null;
    status: ConversationStatus;
    reply_due_at: Date | null;
    external_thread_id: string;
    unit_id: number | null;
    order_id: number | null;
    spam_reason: string | null;
    spam_source: "human" | "rule" | "ai" | null;
  }>(
    `SELECT id, channel, mailbox, status, reply_due_at, external_thread_id, unit_id, order_id, spam_reason, spam_source FROM core.conversations WHERE id = $1`,
    [id],
  );
  if (!c) return null;
  const [msgs, unit, order] = await Promise.all([
    query<{ id: number; direction: "in" | "out"; author_kind: string; status: string; created_at: Date; sent_at: Date | null; send_error: string | null; unsent_at: Date | null }>(
      `SELECT id, direction, author_kind, status, created_at, sent_at, send_error, unsent_at FROM core.messages
        WHERE conversation_id = $1 AND status <> 'discarded' ORDER BY coalesce(sent_at, created_at), id`,
      [id],
    ),
    c.unit_id
      ? query<{ mgmt_no: string; code: string; name: string; status: string; warranty_start: string | null; warranty_end: string | null }>(
          `SELECT u.mgmt_no, s.code, s.name, u.status, w.warranty_start, w.warranty_end FROM core.units u JOIN core.skus s ON s.id = u.sku_id JOIN core.v_unit_warranty w ON w.unit_id = u.id WHERE u.id = $1`,
          [c.unit_id],
        )
      : Promise.resolve([]),
    c.order_id
      ? query<{ id: number; channel: string; external_order_no: string; is_fba: boolean; ordered_at: Date | null; delivered_at: Date | null; status: string; skus: string[] }>(
          `SELECT o.id, o.channel, o.external_order_no, o.is_fba, o.ordered_at, o.delivered_at, o.status,
                  coalesce(array_agg(DISTINCT s.code) FILTER (WHERE s.code IS NOT NULL), '{}') AS skus
             FROM core.orders o LEFT JOIN core.order_lines l ON l.order_id = o.id LEFT JOIN core.skus s ON s.id = l.sku_id
            WHERE o.id = $1 GROUP BY o.id`,
          [c.order_id],
        )
      : Promise.resolve([]),
  ]);
  const keys = piiKeys();
  const [[h], bodies] = await Promise.all([
    piiQuery<HeaderRow>(`SELECT conversation_id, subject_enc, counterpart_enc FROM pii.conversation_headers WHERE conversation_id = $1`, [id]),
    piiQuery<{ message_id: number; body_enc: Buffer }>(`SELECT message_id, body_enc FROM pii.message_bodies WHERE message_id = ANY($1)`, [
      msgs.map((m) => m.id),
    ]),
  ]);
  const body = new Map(bodies.map((b) => [Number(b.message_id), b.body_enc]));
  const counterpart = decryptPii(keys, h?.counterpart_enc);
  // 同じ相手との、ほかの会話の数（ハッシュで数える。相手のアドレスは読まない）
  const [hist] = await piiQuery<{ n: number }>(
    `SELECT count(*)::int AS n FROM pii.conversation_headers o
      WHERE o.counterpart_hash = (SELECT counterpart_hash FROM pii.conversation_headers WHERE conversation_id = $1) AND o.conversation_id <> $1`,
    [id],
  );
  const u = unit[0];
  const o = order[0];
  return {
    id: Number(c.id),
    channel: c.channel,
    mailbox: c.mailbox,
    status: c.status,
    replyDueAt: c.reply_due_at,
    spamReason: c.spam_reason,
    spamSource: c.spam_source,
    threadId: c.external_thread_id,
    name: displayName(c.channel, counterpart),
    counterpart: c.channel === "amazon" || c.channel === "line" ? null : counterpart,
    subject: decryptPii(keys, h?.subject_enc) ?? "",
    messages: msgs.filter((m) => m.status !== "draft" && m.status !== "approved").map((m) => {
      const enc = body.get(Number(m.id));
      const full = m.unsent_at ? "（お客様が送信を取り消しました）" : enc ? (decryptPii(keys, enc) ?? "（本文を読めませんでした）") : "（個人情報の保管期間が過ぎたか、お客様の求めで消しました）";
      // 送った返信は引用を付けないので、そのまま出す
      const text = m.direction === "out" || c.channel === "line" ? full : stripQuoted(full);
      return { id: Number(m.id), direction: m.direction, authorKind: m.author_kind, status: m.status, at: m.sent_at ?? m.created_at, text, fullText: full };
    }),
    draft: (() => {
      const r = msgs.find((m) => m.direction === "out" && (m.status === "draft" || m.status === "approved"));
      return r
        ? {
            id: Number(r.id),
            status: r.status as "draft" | "approved",
            text: decryptPii(keys, body.get(Number(r.id))) ?? "",
            sendError: r.send_error,
            byAi: r.author_kind === "ai_draft",
          }
        : null;
    })(),
    unit: u ? { mgmtNo: u.mgmt_no, skuCode: u.code, skuName: u.name, status: u.status, warrantyStart: u.warranty_start, warrantyEnd: u.warranty_end } : null,
    order: o
      ? { id: Number(o.id), direct: o.channel === "direct", orderNo: o.external_order_no, isFba: o.is_fba, orderedAt: o.ordered_at, deliveredAt: o.delivered_at, status: o.status, skus: o.skus }
      : null,
    history: hist?.n ?? 0,
  };
}

/** 受信箱が使えるか（個人情報の窓口がそろっているか） */
export function inboxReady(): boolean {
  return piiReady();
}

/**
 * 会話の状態を人が変える（返信した・対応不要・迷惑メール・受信箱に戻す）。外には何も送らない。
 * Gmail の会話は、送り主を次の判定に使う：「迷惑メールにする」→ 次から除外、「受信箱に戻す」（迷惑メールから）→ 次から除外しない
 */
export async function setConversationStatus(
  actor: Actor,
  id: number,
  to: ConversationStatus,
): Promise<{ ok: boolean; message: string; from?: ConversationStatus }> {
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "会話が見つかりません。" };
  return withPiiActor(actor, async (c) => {
    const [cur] = (
      await c.query<{ status: ConversationStatus; channel: string; counterpart_hash: Buffer | null }>(
        `SELECT cv.status, cv.channel, h.counterpart_hash FROM core.conversations cv LEFT JOIN pii.conversation_headers h ON h.conversation_id = cv.id
          WHERE cv.id = $1 FOR UPDATE OF cv`,
        [id],
      )
    ).rows;
    if (!cur) return { ok: false, message: "会話が見つかりません。" };
    if (!STATUS_ACTIONS[cur.status].includes(to)) return { ok: false, message: "この会話はもう状態が変わっています。画面を読み直してください。" };
    // 返信待ちに戻すときは期限を付け直さない（Amazon の期限は新しいメッセージが来たときに付く）
    await c.query(
      `UPDATE core.conversations
          SET status = $2,
              reply_due_at = CASE WHEN $2 = 'needs_reply' THEN reply_due_at ELSE NULL END,
              spam_reason = CASE WHEN $2 = 'spam' THEN $3 ELSE NULL END,
              spam_source = CASE WHEN $2 = 'spam' THEN 'human' ELSE NULL END
        WHERE id = $1`,
      [id, to, SPAM_REASONS.human],
    );
    const verdict = to === "spam" ? "block" : cur.status === "spam" && to === "needs_reply" ? "allow" : null;
    if (verdict && cur.channel === "gmail" && cur.counterpart_hash) {
      await c.query(
        `INSERT INTO pii.inbox_senders (counterpart_hash, verdict, set_by) VALUES ($1, $2, $3)
         ON CONFLICT (counterpart_hash) DO UPDATE SET verdict = EXCLUDED.verdict, set_by = EXCLUDED.set_by, updated_at = now()`,
        [cur.counterpart_hash, verdict, actor.kind === "user" ? actor.userId : null],
      );
    }
    return {
      ok: true,
      message: verdict === "block" ? "迷惑メールにしました。この送り主のメールは、次から除外します。" : verdict === "allow" ? "受信箱に戻しました。この送り主のメールは、次から除外しません。" : "変えました。",
      from: cur.status,
    };
  });
}
