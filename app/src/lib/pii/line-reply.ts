import "server-only";
import { createHash } from "node:crypto";
import type { Actor } from "@/lib/db";
import { LINE_OUT_MAX_CHARS, lineConfigFromEnv, lineUserIdOf, type LineConfig } from "@/lib/line/calc";
import { linePush, type Fetch } from "@/lib/line/client";
import { decryptPii } from "@/lib/pii/crypto";
import { piiKeys, withPiiActor } from "@/lib/pii/db";
import { normalizeReplyBody } from "@/lib/pii/reply-calc";

// 受信箱の LINE の返信。人が「承認して送る」を押したときだけ送る（ルール4）。
//   ・承認した時刻から作った鍵（X-Line-Retry-Key）を付ける。送れたか分からないときに送り直しても、LINE が1回しか届けない（24時間まで）
//   ・本文・ユーザー ID は、ログ・エラーの文に出さない

type R = { ok: boolean; message: string };
/** LINE が同じ鍵を覚えているのは24時間。余裕を見て23時間まで送り直す */
const RETRY_HOURS = 23;

/** 返信と、承認した時刻（DB の値のまま）から決まる UUID。書き直して承認し直すと変わる */
function retryKeyOf(messageId: number, approvedAt: string): string {
  const h = createHash("sha256").update(`line-reply:${messageId}:${approvedAt}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export async function sendLineReply(actor: Actor, conversationId: number, deps: { line?: LineConfig | null; f?: Fetch } = {}): Promise<R> {
  if (actor.kind !== "user") return { ok: false, message: "送るのは人だけです。" };
  const config = deps.line === undefined ? lineConfigFromEnv() : deps.line;
  if (!config) return { ok: false, message: "この環境では LINE をつないでいません。" };
  const keys = piiKeys();

  // 1. 承認を残して「送る途中」にする。前に送りかけていれば、承認した時刻（＝鍵）はそのまま
  const claim = await withPiiActor(actor, async (c) => {
    const [r] = (
      await c.query<{ id: number; status: string; body: Buffer; counterpart: Buffer | null; stale: boolean }>(
        `SELECT m.id, m.status, b.body_enc AS body, h.counterpart_enc AS counterpart,
                m.status = 'approved' AND m.approved_at < now() - make_interval(hours => $2) AS stale
           FROM core.messages m JOIN core.conversations cv ON cv.id = m.conversation_id JOIN pii.message_bodies b ON b.message_id = m.id
           LEFT JOIN pii.conversation_headers h ON h.conversation_id = cv.id
          WHERE cv.id = $1 AND cv.channel = 'line' AND m.direction = 'out' AND m.status IN ('draft', 'approved') FOR UPDATE OF m`,
        [conversationId, RETRY_HOURS],
      )
    ).rows;
    if (!r) return { error: "送る返信の下書きがありません。画面を読み直してください。" };
    if (r.stale) {
      const note = "前に送りかけてから1日近くたち、送れていたかを LINE に確かめられません。";
      await c.query(`UPDATE core.messages SET status = 'draft', send_error = $2 WHERE id = $1`, [r.id, note]);
      return { error: `${note}LINE 公式アカウントの画面のトークで、送れていたかを見てください。送れていなければ、もう一度「承認して送る」を押すと送ります。` };
    }
    const text = normalizeReplyBody(decryptPii(keys, r.body));
    const to = lineUserIdOf(decryptPii(keys, r.counterpart));
    if (!text || !to) return { error: "返信の本文か、送り先が読めませんでした。" };
    if (text.length > LINE_OUT_MAX_CHARS) return { error: `LINE で一度に送れるのは${LINE_OUT_MAX_CHARS.toLocaleString("ja-JP")}文字までです。` };
    const [a] = (
      await c.query<{ at: string }>(
        `UPDATE core.messages SET status = 'approved', approved_by = CASE WHEN status = 'draft' THEN $2 ELSE approved_by END,
                approved_at = CASE WHEN status = 'draft' THEN now() ELSE approved_at END, send_error = NULL
          WHERE id = $1 RETURNING extract(epoch FROM approved_at)::text AS at`,
        [r.id, actor.userId],
      )
    ).rows;
    return { id: Number(r.id), text, to, key: retryKeyOf(Number(r.id), a.at), resumed: r.status === "approved" };
  });
  if ("error" in claim) return { ok: false, message: claim.error! };

  // 2. 送る
  const p = await linePush(config, claim.to, claim.text, claim.key, deps.f);

  // 3. 結果を残す（同時に2回押されて、もう片方が先に残していたら何もしない）
  return withPiiActor(actor, async (c) => {
    if (p.result === "sent") {
      const done = await c.query(
        `UPDATE core.messages SET status = 'sent', sent_at = now(), sent_by = $2, external_message_id = $3, send_error = NULL WHERE id = $1 AND status = 'approved'`,
        [claim.id, actor.userId, p.id && `line:${p.id}`],
      );
      if (done.rowCount) {
        await c.query(`UPDATE core.conversations SET status = 'waiting_customer', reply_due_at = NULL, last_outbound_at = now() WHERE id = $1 AND status <> 'spam'`, [conversationId]);
      }
      return { ok: true, message: "LINE で送りました。" };
    }
    // 送り直しで断られたときは、前の分が届いているかもしれない
    const error = p.result === "refused" && claim.resumed ? `${p.message}前に送った分が届いていないかを、LINE 公式アカウントの画面で確かめてください。` : p.message;
    // 断られた（送っていない）ときは下書きに戻す。分からないときは「送る途中」のまま（同じ鍵で送り直す）
    await c.query(`UPDATE core.messages SET status = $2, send_error = $3 WHERE id = $1 AND status = 'approved'`, [claim.id, p.result === "refused" ? "draft" : "approved", error]);
    return { ok: false, message: p.result === "refused" ? error : `${p.message}もう一度「承認して送る」を押すと、二重に届かないように送り直します。` };
  });
}
