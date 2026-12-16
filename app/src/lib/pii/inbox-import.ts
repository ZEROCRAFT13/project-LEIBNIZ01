import "server-only";
import { query, withActor, type Actor } from "@/lib/db";
import { gmailConfigFromEnv, gmailGet, type Fetch, type GmailConfig } from "@/lib/gmail/client";
import { getGmailAccess, reportGmailHealth } from "@/lib/gmail/connection";
import { extractMailText, type GmailPart } from "@/lib/gmail/mime";
import { encryptPii, hashPii } from "@/lib/pii/crypto";
import { piiKeys, piiReady, withPiiActor } from "@/lib/pii/db";
import { fromSupplier, salesDecision, salesScore, supplierDomain, type SalesHeaders } from "@/lib/pii/sales-calc";
import {
  classifyInboxMail,
  findMailRefs,
  inboxAddressesFromEnv,
  inboxMailQuery,
  MAX_BODY_CHARS,
  replyDueAt,
  type InboxHeaders,
  type SkipReason,
} from "@/lib/pii/inbox-calc";

// 受信箱（F2）：問い合わせ用のアドレス（info@・support@ などの別名）に届いたメールを Gmail から取り込む。
//   ・Gmail は仕入れと同じつなぎ方（gmail/connection.ts）で読むだけ（gmail.readonly）。読むあて先は GMAIL_INBOX_TO
//   ・Amazon の購入者のメッセージ（@marketplace.amazon.co.jp から届く）は「Amazon」、ほかは「Gmail」の会話にする。
//     同じ Gmail のスレッドは1つの会話。Amazon は受け取ってから24時間を返信の期限にする
//   ・件名・相手・本文は暗号化して pii に置く（個人情報の窓口 zb_pii で書く）。core に入るのは会話の状態・期限・番号だけ
//   ・本文の管理番号・注文番号から、個体と注文を会話にひもづける
//   ・どのメールを読んだかは Gmail の ID だけで残す（core.inbox_mails）。件名・相手・本文はログにもエラーの文にも出さない

const KIND = "gmail_inbox";

/** 受信箱の取り込みに要るものがそろっているか（Gmail の鍵・問い合わせ用のアドレス・個人情報の窓口）。そろっていなければ理由 */
export function inboxSetup(
  env: Record<string, string | undefined> = process.env,
): { ok: true; config: GmailConfig; addresses: string[] } | { ok: false; note: string } {
  const config = gmailConfigFromEnv(env);
  if (!config) return { ok: false, note: "Gmail の鍵がない環境" };
  const addresses = inboxAddressesFromEnv(env, config.domain);
  if (!addresses) return { ok: false, note: "問い合わせ用のアドレス（GMAIL_INBOX_TO）がないか、書き方がちがう" };
  if (!piiReady()) return { ok: false, note: "個人情報の窓口（DATABASE_URL_PII・鍵）がない環境" };
  return { ok: true, config, addresses };
}
const MAX_MESSAGES = 200;

export type InboxImportSummary = {
  listed: number;
  imported: number;
  amazon: number;
  skipped: number;
  duplicate: number;
  errors: number;
  /** ルールで営業メールとして除外した数（前の記録にはない） */
  excluded?: number;
};
/**
 * conversationIds：新しいメッセージが入った会話（返信の下書きを頼むため）。
 * classifyIds：営業メールかルールでは決めきれなかった新しい会話（ローカルLLMに聞く）。画面・ログには出さない
 */
export type InboxImportResult =
  | { ok: true; summary: InboxImportSummary; conversationIds: number[]; classifyIds: number[] }
  | { ok: false; error: string; needsReauth?: boolean };

type ListReply = { messages?: { id?: unknown }[]; nextPageToken?: unknown };
type MessageReply = { id?: unknown; threadId?: unknown; internalDate?: unknown; payload?: GmailPart };

const GMAIL_ID = /^[0-9a-f]{8,32}$/;

function headersOf(payload: GmailPart | undefined): InboxHeaders {
  const get = (name: string) =>
    (payload?.headers ?? [])
      .filter((h) => h.name?.toLowerCase() === name)
      .map((h) => h.value ?? "")
      .join(", ");
  return { from: get("from"), to: get("to"), cc: get("cc"), deliveredTo: get("delivered-to"), subject: get("subject") };
}

/** 営業メールの判定に使う見出し（配信停止の案内など） */
function salesHeadersOf(payload: GmailPart | undefined, subject: string): SalesHeaders {
  const get = (name: string) =>
    (payload?.headers ?? [])
      .filter((h) => h.name?.toLowerCase() === name)
      .map((h) => h.value ?? "")
      .join(" ");
  return { listUnsubscribe: get("list-unsubscribe"), precedence: get("precedence"), listId: get("list-id"), subject };
}

function isUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: unknown }).code === "23505";
}

export async function importInboxMails(
  config: GmailConfig,
  inboxAddresses: string[],
  actor: Actor,
  mode: "manual" | "scheduled",
  days: number,
  f: Fetch = fetch,
): Promise<InboxImportResult> {
  const run = await withActor(actor, (c) =>
    c.query<{ id: number }>(`INSERT INTO core.integration_runs (kind, mode) VALUES ($1, $2) RETURNING id`, [KIND, mode]),
  );
  const runId = run.rows[0].id;
  const summary: InboxImportSummary = { listed: 0, imported: 0, amazon: 0, skipped: 0, duplicate: 0, errors: 0, excluded: 0 };
  const touched: number[] = [];
  const toClassify: number[] = [];
  const finish = async (ok: boolean, error: string | null) => {
    await withActor(actor, async (c) => {
      await c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = $2, error = $3, summary = $4 WHERE id = $1`, [
        runId,
        ok,
        error?.slice(0, 300) ?? null,
        JSON.stringify(summary),
      ]);
    });
    if (mode === "scheduled") await reportGmailHealth(ok, error);
  };

  const access = await getGmailAccess(config, actor, f);
  if (!access.ok) {
    await finish(false, access.error);
    return { ok: false, error: access.error, needsReauth: access.needsReauth };
  }
  const keys = piiKeys();
  // 仕入先（サイトのドメイン）からのメールは、営業メールとして除外しない
  const supplierDomains = (await query<{ website: string | null }>(`SELECT website FROM core.suppliers WHERE website IS NOT NULL`))
    .map((r) => supplierDomain(r.website))
    .filter((d): d is string => d !== null);

  try {
    const ids: string[] = [];
    let pageToken = "";
    while (ids.length < MAX_MESSAGES) {
      const q: Record<string, string> = { q: inboxMailQuery(days, inboxAddresses), maxResults: "100" };
      if (pageToken) q.pageToken = pageToken;
      const r = (await gmailGet(access.accessToken, "/messages", q, f)) as ListReply;
      for (const m of r.messages ?? []) if (typeof m.id === "string" && GMAIL_ID.test(m.id)) ids.push(m.id);
      if (typeof r.nextPageToken !== "string" || r.nextPageToken === "") break;
      pageToken = r.nextPageToken;
    }
    summary.listed = ids.length;
    const done = new Set(
      (await query<{ id: string }>(`SELECT gmail_id AS id FROM core.inbox_mails WHERE gmail_id = ANY($1)`, [ids])).map((r) => r.id),
    );

    for (const id of ids.filter((x) => !done.has(x))) {
      let msg: MessageReply;
      try {
        msg = (await gmailGet(access.accessToken, `/messages/${id}`, { format: "full" }, f)) as MessageReply;
      } catch {
        summary.errors += 1; // 記録しない：次の読み込みでもう一度
        continue;
      }
      const receivedAt =
        typeof msg.internalDate === "string" && /^\d+$/.test(msg.internalDate) ? new Date(Number(msg.internalDate)) : new Date();
      const threadId = typeof msg.threadId === "string" && GMAIL_ID.test(msg.threadId) ? msg.threadId : id;
      const h = headersOf(msg.payload);
      const cls = classifyInboxMail(h, inboxAddresses, config.domain);

      try {
        if (cls.kind === "skip") {
          await recordSkip(actor, id, receivedAt, cls.reason);
          summary.skipped += 1;
          continue;
        }
        const body = (msg.payload ? extractMailText(msg.payload) : null) ?? "";
        const refs = findMailRefs(`${h.subject}\n${body}`);
        const counterpart = cls.from.name ? `${cls.from.name} <${cls.from.address}>` : cls.from.address;
        const imported = await withPiiActor(actor, async (c) => {
          const [unit] = (
            await c.query<{ id: number }>(`SELECT id FROM core.units WHERE mgmt_no = ANY($1) ORDER BY mgmt_no LIMIT 1`, [refs.mgmtNos])
          ).rows;
          const [order] = (
            await c.query<{ id: number }>(`SELECT id FROM core.orders WHERE external_order_no = ANY($1) ORDER BY id LIMIT 1`, [
              refs.orderNos,
            ])
          ).rows;
          // 既にいるお客様（メールアドレスのハッシュが1人だけ合う）。Amazon の中継アドレスでは探さない
          let customerId: number | null = null;
          if (cls.channel === "gmail") {
            const hit = (
              await c.query<{ customer_id: number }>(`SELECT customer_id FROM pii.customer_profiles WHERE email_hash = $1 LIMIT 2`, [
                hashPii(keys, cls.from.address),
              ])
            ).rows;
            if (hit.length === 1) customerId = hit[0].customer_id;
          }
          const conv = await c.query<{ id: number }>(
            `INSERT INTO core.conversations AS cv
               (channel, mailbox, external_thread_id, unit_id, order_id, customer_id, status, reply_due_at, last_inbound_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'needs_reply', $7, $8)
             ON CONFLICT (channel, external_thread_id) DO UPDATE SET
               mailbox         = coalesce(cv.mailbox, EXCLUDED.mailbox),
               unit_id         = coalesce(cv.unit_id, EXCLUDED.unit_id),
               order_id        = coalesce(cv.order_id, EXCLUDED.order_id),
               customer_id     = coalesce(cv.customer_id, EXCLUDED.customer_id),
               -- 迷惑メールにしたものは戻さない。それ以外は「返信待ち」に戻す
               status          = CASE WHEN cv.status = 'spam' THEN 'spam' ELSE 'needs_reply' END,
               -- 返信待ちのあいだは、いちばん早い期限のまま
               reply_due_at    = CASE WHEN cv.status = 'needs_reply' THEN least(cv.reply_due_at, EXCLUDED.reply_due_at)
                                      ELSE EXCLUDED.reply_due_at END,
               last_inbound_at = greatest(cv.last_inbound_at, EXCLUDED.last_inbound_at)
             RETURNING id`,
            [cls.channel, cls.mailbox, threadId, unit?.id ?? null, order?.id ?? null, customerId, replyDueAt(cls.channel, receivedAt), receivedAt],
          );
          const conversationId = conv.rows[0].id;
          const fromHash = hashPii(keys, cls.from.address);
          // 前からある会話か（届いた・送ったメッセージがもうある）
          const ongoing = ((await c.query(`SELECT 1 FROM core.messages WHERE conversation_id = $1 LIMIT 1`, [conversationId])).rowCount ?? 0) > 0;
          await c.query(
            `INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash)
             VALUES ($1, $2, $3, $4) ON CONFLICT (conversation_id) DO NOTHING`,
            [conversationId, encryptPii(keys, h.subject), encryptPii(keys, counterpart), fromHash],
          );
          // 営業メールの除外（P2）：新しい Gmail の会話だけ。守るもの（番号・お客様・仕入先・前に返信した相手・戻した送り主）は除外しない
          let decided: "keep" | "spam" | "ask_ai" = "keep";
          if (cls.channel === "gmail" && !ongoing) {
            const [sender] = (
              await c.query<{ verdict: string }>(`SELECT verdict FROM pii.inbox_senders WHERE counterpart_hash = $1`, [fromHash])
            ).rows;
            const replied =
              ((
                await c.query(
                  `SELECT 1 FROM pii.conversation_headers ph JOIN core.messages m ON m.conversation_id = ph.conversation_id
                    WHERE ph.counterpart_hash = $1 AND m.direction = 'out' AND m.status = 'sent' LIMIT 1`,
                  [fromHash],
                )
              ).rowCount ?? 0) > 0;
            const d = salesDecision(
              {
                hasRefs: refs.mgmtNos.length > 0 || refs.orderNos.length > 0,
                isCustomer: customerId !== null,
                isSupplier: fromSupplier(cls.from.address, supplierDomains),
                repliedBefore: replied,
                allowed: sender?.verdict === "allow",
                ongoing,
              },
              sender?.verdict === "block",
              salesScore(salesHeadersOf(msg.payload, h.subject), body),
            );
            decided = d.kind;
            if (d.kind === "spam") {
              await c.query(
                `UPDATE core.conversations SET status = 'spam', spam_reason = $2, spam_source = 'rule', reply_due_at = NULL WHERE id = $1`,
                [conversationId, d.reason],
              );
            }
          }
          const m = await c.query<{ id: number }>(
            `INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id, created_at)
             VALUES ($1, 'in', 'customer', 'received', $2, $3) RETURNING id`,
            [conversationId, id, receivedAt],
          );
          const messageId = m.rows[0].id;
          await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [
            messageId,
            encryptPii(keys, body.slice(0, MAX_BODY_CHARS)),
          ]);
          await c.query(`INSERT INTO core.inbox_mails (gmail_id, received_at, result, message_id) VALUES ($1, $2, 'imported', $3)`, [
            id,
            receivedAt,
            messageId,
          ]);
          if (decided === "ask_ai") toClassify.push(Number(conversationId));
          else if (decided === "keep") touched.push(Number(conversationId));
          return decided;
        });
        if (imported) {
          summary.imported += 1;
          if (cls.channel === "amazon") summary.amazon += 1;
          if (imported === "spam") summary.excluded = (summary.excluded ?? 0) + 1;
        }
      } catch (e) {
        if (isUniqueViolation(e)) {
          summary.duplicate += 1; // ほかの読み込みが先に取り込んだ
          continue;
        }
        throw e;
      }
    }

    await finish(true, null);
    return { ok: true, summary, conversationIds: touched, classifyIds: toClassify };
  } catch (e) {
    // エラーの文に件名・本文は入らない（Gmail と DB のエラーだけ）
    const message = e instanceof Error ? e.message : "不明なエラー";
    await finish(false, message);
    return { ok: false, error: message };
  }
}

async function recordSkip(actor: Actor, id: string, receivedAt: Date, reason: SkipReason): Promise<void> {
  await withPiiActor(actor, (c) =>
    c.query(
      `INSERT INTO core.inbox_mails (gmail_id, received_at, result, skip_reason) VALUES ($1, $2, 'skipped', $3)
       ON CONFLICT (gmail_id) DO NOTHING`,
      [id, receivedAt, reason],
    ),
  );
}

/** 最後の取り込み（設定の画面・見回り用）。件数だけ */
export async function lastInboxImport(): Promise<{ finishedAt: Date | null; ok: boolean | null; summary: InboxImportSummary | null } | null> {
  const [r] = await query<{ finished_at: Date | null; ok: boolean | null; summary: InboxImportSummary | null }>(
    `SELECT finished_at, ok, summary FROM core.integration_runs WHERE kind = $1 ORDER BY id DESC LIMIT 1`,
    [KIND],
  );
  return r ? { finishedAt: r.finished_at, ok: r.ok, summary: r.summary } : null;
}
