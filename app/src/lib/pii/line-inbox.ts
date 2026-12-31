import "server-only";
import type { PoolClient } from "pg";
import { lineCounterpart, type LineConfig, type LineEvent } from "@/lib/line/calc";
import { lineDisplayName, lineReply, type Fetch } from "@/lib/line/client";
import { getLineAck } from "@/lib/inbox-settings";
import { decryptPii, encryptPii, hashPii } from "@/lib/pii/crypto";
import { piiKeys, piiQuery, withPiiActor } from "@/lib/pii/db";
import { findMailRefs } from "@/lib/pii/inbox-calc";

// LINE 公式アカウントに届いたメッセージを、受信箱に入れる（仕様書 F2）。
//   ・1人のお客様につき、会話は1つ。会話の番号にはユーザー ID を置かず、ハッシュを置く（ユーザー ID は pii に暗号化して置く）
//   ・同じ知らせが2回届いても、メッセージは1つ（LINE は届かなかったと見ると送り直す）
//   ・お客様が送信を取り消したら、本文を消す
//   ・やり取りの始まり（はじめてか、前のやり取りから24時間たっている）だけ、代表・管理が設定で決めた定型の案内を自動で返す
//     （ルール4の例外「LINE の定型の聞き取り・案内」。設定が空なら返さない）

const SYSTEM = { kind: "system" } as const;

export type LineReceived = {
  /** 新しいメッセージが入った会話（返信の下書きを頼むため） */
  conversationIds: number[];
};

export async function receiveLineEvents(config: LineConfig, events: LineEvent[], f: Fetch = fetch): Promise<LineReceived> {
  const touched = new Set<number>();
  for (const e of events) {
    if (e.kind === "unsend") await unsend(e.messageId);
    else {
      const r = await receive(config, e, f);
      if (!r) continue;
      touched.add(r.id);
      if (r.fresh && e.replyToken) await acknowledge(config, r.id, e.replyToken, f).catch(() => undefined); // 案内が失敗しても、受けたことは変わらない
    }
  }
  return { conversationIds: [...touched] };
}

async function receive(config: LineConfig, e: Extract<LineEvent, { kind: "message" }>, f: Fetch): Promise<{ id: number; fresh: boolean } | null> {
  const keys = piiKeys();
  const hash = hashPii(keys, e.userId);
  // 名前をまだ知らない相手だけ、表示名を聞く（DB の処理の外で）
  const [known] = await piiQuery<{ counterpart_enc: Buffer | null }>(
    `SELECT h.counterpart_enc FROM pii.conversation_headers h JOIN core.conversations cv ON cv.id = h.conversation_id WHERE cv.channel = 'line' AND h.counterpart_hash = $1`,
    [hash],
  );
  const named = known && !decryptPii(keys, known.counterpart_enc)?.startsWith("<U");
  const counterpart = named ? null : lineCounterpart(await lineDisplayName(config, e.userId, f), e.userId);
  return withPiiActor(SYSTEM, async (c) => {
    const thread = `line:${hash.toString("hex")}`;
    await c.query(`INSERT INTO core.conversations (channel, external_thread_id) VALUES ('line', $1) ON CONFLICT (channel, external_thread_id) DO NOTHING`, [thread]);
    const [cv] = (await c.query<{ id: number; status: string }>(`SELECT id, status FROM core.conversations WHERE channel = 'line' AND external_thread_id = $1 FOR UPDATE`, [thread])).rows;
    const recent = await c.query(`SELECT 1 FROM core.messages WHERE conversation_id = $1 AND status IN ('received', 'sent') AND coalesce(sent_at, created_at) > $2::timestamptz - interval '24 hours' LIMIT 1`, [cv.id, e.at]);
    const m = await c.query<{ id: number }>(
      `INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id, created_at) VALUES ($1, 'in', 'customer', 'received', $2, $3)
       ON CONFLICT (external_message_id) WHERE direction = 'in' AND external_message_id IS NOT NULL DO NOTHING RETURNING id`,
      [cv.id, `line:${e.messageId}`, e.at],
    );
    if (!m.rows[0]) return null; // もう受けた
    await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.rows[0].id, encryptPii(keys, e.text)]);
    if (counterpart) {
      await c.query(
        `INSERT INTO pii.conversation_headers (conversation_id, counterpart_enc, counterpart_hash) VALUES ($1, $2, $3)
         ON CONFLICT (conversation_id) DO UPDATE SET counterpart_enc = EXCLUDED.counterpart_enc, updated_at = now()`,
        [cv.id, encryptPii(keys, counterpart), hash],
      );
    }
    const found = await refs(c, e.text);
    // 続きが届いたら返信待ちに戻す（人が迷惑メールにしたものは、そのまま）。同じ人が別の個体のことを書いたら、新しいほうに付け替える
    await c.query(
      `UPDATE core.conversations SET unit_id = coalesce($2, unit_id), order_id = coalesce($3, order_id), last_inbound_at = greatest(last_inbound_at, $4),
              status = CASE WHEN status = 'spam' THEN status ELSE 'needs_reply' END WHERE id = $1`,
      [cv.id, found.unitId, found.orderId, e.at],
    );
    return { id: Number(cv.id), fresh: recent.rowCount === 0 && cv.status !== "spam" };
  });
}

/** 定型の案内を返し、返したものを会話に残す（届いた時刻のあとに並ぶ） */
async function acknowledge(config: LineConfig, conversationId: number, replyToken: string, f: Fetch): Promise<void> {
  const text = await getLineAck();
  if (!text || !(await lineReply(config, replyToken, text, f))) return;
  await withPiiActor(SYSTEM, async (c) => {
    const [m] = (
      await c.query<{ id: number }>(`INSERT INTO core.messages (conversation_id, direction, author_kind, status, sent_at) VALUES ($1, 'out', 'auto_reply', 'sent', now()) RETURNING id`, [conversationId])
    ).rows;
    await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.id, encryptPii(piiKeys(), text)]);
  });
}

async function refs(c: PoolClient, text: string): Promise<{ unitId: number | null; orderId: number | null }> {
  const r = findMailRefs(text);
  const [u] = (await c.query<{ id: number }>(`SELECT id FROM core.units WHERE mgmt_no = ANY($1) ORDER BY mgmt_no LIMIT 1`, [r.mgmtNos])).rows;
  const [o] = (await c.query<{ id: number }>(`SELECT id FROM core.orders WHERE external_order_no = ANY($1) ORDER BY id LIMIT 1`, [r.orderNos])).rows;
  return { unitId: u?.id ?? null, orderId: o?.id ?? null };
}

async function unsend(messageId: string): Promise<void> {
  await withPiiActor(SYSTEM, async (c) => {
    const [m] = (
      await c.query<{ id: number }>(`UPDATE core.messages SET unsent_at = now() WHERE external_message_id = $1 AND direction = 'in' AND unsent_at IS NULL RETURNING id`, [`line:${messageId}`])
    ).rows;
    if (m) await c.query(`DELETE FROM pii.message_bodies WHERE message_id = $1`, [m.id]);
  });
}
