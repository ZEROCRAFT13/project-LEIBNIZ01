import "server-only";
import type { JobKind } from "@/lib/ai/jobs";
import { query } from "@/lib/db";
import { decryptPii } from "@/lib/pii/crypto";
import { piiKeys, piiQuery } from "@/lib/pii/db";
import { stripQuoted } from "@/lib/pii/inbox-calc";
import { CLASSIFY_FORMAT, CLASSIFY_PROMPT, classifyInput, classifyResult } from "@/lib/pii/sales-calc";

// 営業メールかどうかを、ローカルLLMに聞く仕事（仕様書 F2・P2）。ルールで決めきれなかった新しい Gmail の会話だけ。
//   ・メールの文面を読むので、個人情報の窓口（zb_pii）で読む。結果には文面を入れない（分類と、除外したかだけ）
//   ・営業メールなら「迷惑メール」にし、理由（決まった言葉）を残す。問い合わせなら、返信の下書きを頼む
//   ・人がもう触った会話（返信待ちでない・返信を書いた）は変えない

export const classifyMailJob: JobKind = {
  kind: "classify_mail",
  prompt: CLASSIFY_PROMPT,
  containsPii: true,
  async build(_c, job) {
    if (job.subjectType !== "conversation") return { error: "仕事の対象がちがいます" };
    const [cv] = await query<{ channel: string; status: string; first_in: number | null; has_out: boolean }>(
      `SELECT channel, status,
              (SELECT id FROM core.messages m WHERE m.conversation_id = cv.id AND m.direction = 'in' ORDER BY m.created_at, m.id LIMIT 1) AS first_in,
              EXISTS (SELECT 1 FROM core.messages m WHERE m.conversation_id = cv.id AND m.direction = 'out') AS has_out
         FROM core.conversations cv WHERE id = $1`,
      [job.subjectId],
    );
    if (!cv || cv.channel !== "gmail") return { error: "Gmail の会話ではありません" };
    if (cv.status !== "needs_reply" || cv.has_out) return { error: "人がもう対応した会話です" };
    if (!cv.first_in) return { error: "メッセージがありません" };
    const keys = piiKeys();
    const [[h], [b]] = await Promise.all([
      piiQuery<{ subject_enc: Buffer | null }>(`SELECT subject_enc FROM pii.conversation_headers WHERE conversation_id = $1`, [job.subjectId]),
      piiQuery<{ body_enc: Buffer }>(`SELECT body_enc FROM pii.message_bodies WHERE message_id = $1`, [cv.first_in]),
    ]);
    return {
      messages: [
        { role: "system", content: CLASSIFY_PROMPT.body },
        { role: "user", content: classifyInput(decryptPii(keys, h?.subject_enc) ?? "", stripQuoted(decryptPii(keys, b?.body_enc) ?? "")) },
      ],
      format: CLASSIFY_FORMAT as unknown as Record<string, unknown>,
    };
  },
  async accept(c, job, output) {
    const r = classifyResult(output);
    if (!r) return null;
    if (r.reason) {
      const u = await c.query(
        `UPDATE core.conversations cv SET status = 'spam', spam_reason = $2, spam_source = 'ai', reply_due_at = NULL
          WHERE id = $1 AND status = 'needs_reply' AND NOT EXISTS (SELECT 1 FROM core.messages m WHERE m.conversation_id = cv.id AND m.direction = 'out')`,
        [job.subjectId, r.reason],
      );
      return { category: r.category, excluded: (u.rowCount ?? 0) > 0 };
    }
    // 問い合わせなら、返信の下書きを頼む（もう頼んでいる・書きかけがあれば頼まない）
    const d = await c.query(
      `INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, priority)
       SELECT 'draft_reply', 'local', 'conversation', $1, 5
        WHERE NOT EXISTS (SELECT 1 FROM core.ai_jobs WHERE kind = 'draft_reply' AND subject_type = 'conversation' AND subject_id = $1 AND status IN ('queued', 'claimed'))
          AND NOT EXISTS (SELECT 1 FROM core.messages WHERE conversation_id = $1 AND direction = 'out' AND status IN ('draft', 'approved'))
          AND EXISTS (SELECT 1 FROM core.conversations WHERE id = $1 AND status = 'needs_reply')`,
      [job.subjectId],
    );
    return { category: r.category, excluded: false, draftQueued: (d.rowCount ?? 0) > 0 };
  },
};
