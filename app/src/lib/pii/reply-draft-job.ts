import "server-only";
import type { JobKind } from "@/lib/ai/jobs";
import { orderProgress } from "@/lib/allocations";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { decryptPii, encryptPii } from "@/lib/pii/crypto";
import { piiKeys, piiQuery, withPiiActor } from "@/lib/pii/db";
import { stageLabel } from "@/lib/progress-calc";
import { stripQuoted } from "@/lib/pii/inbox-calc";
import { buildDraftInput, parseDraftOutput, REPLY_DRAFT_FORMAT, REPLY_DRAFT_PROMPT, type DraftContext } from "@/lib/pii/reply-draft-calc";

// 受信箱の返信の下書きを、ローカルLLMに作らせる仕事（仕様書 F2）。お客様の文面を読むので、個人情報の窓口（zb_pii）で読み書きする。
//   ・仕事の対象は会話（subject_type = 'conversation'）。結果（core.ai_jobs.result）には本文を入れない（下書きの番号と文字数だけ）
//   ・人の書いた下書きがあれば、上書きしない。返信待ちでなくなった会話には作らない
//   ・できた下書きは返信の欄に入るだけ。送るのは人が「承認して送る」を押したとき（ルール4）

async function draftContext(conversationId: number): Promise<DraftContext | { error: string }> {
  const [c] = await query<{
    channel: string;
    status: string;
    unit_id: number | null;
    order_id: number | null;
    open_reply: boolean;
  }>(
    `SELECT channel, status, unit_id, order_id,
            EXISTS (SELECT 1 FROM core.messages m WHERE m.conversation_id = cv.id AND m.direction = 'out' AND m.status IN ('draft', 'approved')) AS open_reply
       FROM core.conversations cv WHERE id = $1`,
    [conversationId],
  );
  if (!c) return { error: "その会話はありません" };
  if (c.channel !== "amazon" && c.channel !== "gmail" && c.channel !== "page" && c.channel !== "line") return { error: "この会話の下書きはまだ作れません" };
  if (c.status !== "needs_reply") return { error: "返信待ちではない会話です" };
  if (c.open_reply) return { error: "もう返信の下書きがあります" };
  const msgs = await query<{ id: number; direction: "in" | "out"; created_at: Date; sent_at: Date | null }>(
    `SELECT id, direction, created_at, sent_at FROM core.messages WHERE conversation_id = $1 AND status IN ('received', 'sent')
      ORDER BY coalesce(sent_at, created_at), id`,
    [conversationId],
  );
  if (!msgs.some((m) => m.direction === "in")) return { error: "お客様のメッセージがありません" };
  const [unit] = c.unit_id
    ? await query<{ mgmt_no: string; name: string; status: string; warranty_start: string | null; warranty_end: string | null }>(
        `SELECT u.mgmt_no, s.name, u.status, w.warranty_start, w.warranty_end FROM core.units u JOIN core.skus s ON s.id = u.sku_id JOIN core.v_unit_warranty w ON w.unit_id = u.id WHERE u.id = $1`,
        [c.unit_id],
      )
    : [];
  const [order] = c.order_id
    ? await query<{ channel: string; external_order_no: string; is_fba: boolean; ordered_at: Date | null; delivered_at: Date | null }>(
        `SELECT channel, external_order_no, is_fba, ordered_at, delivered_at FROM core.orders WHERE id = $1`,
        [c.order_id],
      )
    : [];
  const progress = c.order_id && order?.channel === "direct" ? (await orderProgress(c.order_id)).map((u) => stageLabel[u.stage]).join("・") : undefined;
  const keys = piiKeys();
  const [[h], bodies] = await Promise.all([
    piiQuery<{ subject_enc: Buffer | null }>(`SELECT subject_enc FROM pii.conversation_headers WHERE conversation_id = $1`, [conversationId]),
    piiQuery<{ message_id: number; body_enc: Buffer }>(`SELECT message_id, body_enc FROM pii.message_bodies WHERE message_id = ANY($1)`, [msgs.map((m) => m.id)]),
  ]);
  const body = new Map(bodies.map((b) => [Number(b.message_id), b.body_enc]));
  return {
    channel: c.channel,
    subject: decryptPii(keys, h?.subject_enc) ?? "",
    messages: msgs.map((m) => {
      const t = decryptPii(keys, body.get(Number(m.id))) ?? "";
      return { direction: m.direction, at: m.sent_at ?? m.created_at, text: m.direction === "in" ? stripQuoted(t) : t };
    }),
    unit: unit
      ? { mgmtNo: unit.mgmt_no, skuName: unit.name, status: unit.status, warrantyStart: unit.warranty_start, warrantyEnd: unit.warranty_end }
      : null,
    order: order ? { orderNo: order.external_order_no, isFba: order.is_fba, orderedAt: order.ordered_at, deliveredAt: order.delivered_at, progress } : null,
  };
}

/** できた下書きを入れる。人の下書きができていた・返信待ちでなくなったときは入れない */
async function saveAiDraft(conversationId: number, text: string): Promise<{ saved: true; messageId: number } | { saved: false; reason: string }> {
  const keys = piiKeys();
  return withPiiActor({ kind: "ai" }, async (c) => {
    const [cv] = (await c.query<{ status: string }>(`SELECT status FROM core.conversations WHERE id = $1 FOR UPDATE`, [conversationId])).rows;
    if (!cv || cv.status !== "needs_reply") return { saved: false as const, reason: "返信待ちではなくなっていた" };
    const open = await c.query(`SELECT 1 FROM core.messages WHERE conversation_id = $1 AND direction = 'out' AND status IN ('draft', 'approved')`, [conversationId]);
    if (open.rowCount) return { saved: false as const, reason: "人の下書きが先にできていた" };
    const m = await c.query<{ id: number }>(
      `INSERT INTO core.messages (conversation_id, direction, author_kind, status) VALUES ($1, 'out', 'ai_draft', 'draft') RETURNING id`,
      [conversationId],
    );
    await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.rows[0].id, encryptPii(keys, text)]);
    return { saved: true as const, messageId: Number(m.rows[0].id) };
  });
}

export const replyDraftJob: JobKind = {
  kind: "draft_reply",
  prompt: REPLY_DRAFT_PROMPT,
  containsPii: true, // お客様の文面（ローカルLLMだけで扱う）
  async build(_c, job) {
    if (job.subjectType !== "conversation") return { error: "仕事の対象がちがいます" };
    const ctx = await draftContext(job.subjectId);
    if ("error" in ctx) return ctx;
    return {
      messages: [
        { role: "system", content: REPLY_DRAFT_PROMPT.body },
        { role: "user", content: buildDraftInput(ctx, todayJst()) },
      ],
      format: REPLY_DRAFT_FORMAT as unknown as Record<string, unknown>,
    };
  },
  async accept(_c, job, output) {
    const text = parseDraftOutput(output);
    if (!text) return null;
    const r = await saveAiDraft(job.subjectId, text);
    // 結果には本文を入れない
    return r.saved ? { saved: true, messageId: r.messageId, chars: text.length } : { saved: false, reason: r.reason };
  },
  // 下書きに、作った呼び出しの記録をひもづける（core.messages.ai_call_id）
  async linkCall(c, _job, result, callId) {
    const id = Number((result as { messageId?: unknown }).messageId);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    await c.query(`UPDATE core.messages SET ai_call_id = $2 WHERE id = $1 AND author_kind = 'ai_draft' AND status = 'draft'`, [id, callId]);
  },
};
