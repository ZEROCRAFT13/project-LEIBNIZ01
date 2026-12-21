import "server-only";
import { query, withActor } from "@/lib/db";
import { callClaude } from "@/lib/ai/claude";
import { AcceptError, JOB_KINDS } from "@/lib/ai/jobs";

// 事務所の LLM で読めなかった仕事を、Claude に回す（代表の決定。CLAUDE.md ルール3）。
//   ・回すのは、仕入れのメールの読み取りと、仕入れの明細の仕分けだけ
//   ・事務所の LLM で失敗した（何度か試してだめだった）か、30分たっても読まれない（サーバーが止まっている）もの
//   ・Claude へは callClaude が伏せ字にして送り、伏せ字にしても個人情報らしいものが残れば送らない。呼び出しは core.ai_calls に残る
//   ・Claude でもだめなら、その仕事は「Claude でも失敗」にして、もう回さない（手で登録する）

const KINDS = ["read_order_mail", "classify_purchase_lines"];
const WAIT_MINUTES = 30;
const MAX_PER_RUN = 10;

/** 文の中の JSON（最初の { から最後の } まで）を読む */
export function jsonOf(text: string): unknown {
  const a = text.indexOf("{");
  const b = text.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(text.slice(a, b + 1));
  } catch {
    return null;
  }
}

export type FallbackDeps = { claude?: typeof callClaude };

export async function runClaudeFallbacks(deps: FallbackDeps = {}, env: Record<string, string | undefined> = process.env): Promise<{ tried: number; done: number; failed: number }> {
  // Claude の鍵がない環境（検証など）では回さない（回すと「Claude でも失敗」になってしまうため）
  if (!deps.claude && !env.ANTHROPIC_API_KEY?.trim()) return { tried: 0, done: 0, failed: 0 };
  const claude = deps.claude ?? callClaude;
  const jobs = await query<{ id: number }>(
    `SELECT id::int AS id FROM core.ai_jobs
      WHERE kind = ANY($1::text[]) AND route = 'local'
        AND (status = 'failed' OR (status = 'queued' AND created_at < now() - make_interval(mins => $2)))
      ORDER BY id LIMIT $3`,
    [KINDS, WAIT_MINUTES, MAX_PER_RUN],
  );
  const out = { tried: 0, done: 0, failed: 0 };
  for (const { id } of jobs) {
    // 1) 取る（Claude に回したことにする）＋入力を組み立てる
    const built = await withActor({ kind: "ai" }, async (c) => {
      const j = (
        await c.query<{ kind: string; subject_type: string; subject_id: number }>(
          `UPDATE core.ai_jobs SET route = 'claude', status = 'claimed', claimed_by = 'claude', lease_until = now() + interval '10 minutes', attempts = attempts + 1
            WHERE id = $1 AND route = 'local' AND status IN ('failed', 'queued') RETURNING kind, subject_type, subject_id::int AS subject_id`,
          [id],
        )
      ).rows[0];
      if (!j) return null;
      const kind = JOB_KINDS[j.kind];
      const b = await kind.build(c, { subjectType: j.subject_type, subjectId: j.subject_id });
      return { job: j, kind, b };
    });
    if (!built) continue;
    out.tried += 1;
    const { job, kind, b } = built;
    const fail = async (error: string, aiCallId: number | null) => {
      out.failed += 1;
      await withActor({ kind: "ai" }, (c) =>
        c.query(`UPDATE core.ai_jobs SET status = 'failed', error = $2, ai_call_id = coalesce($3, ai_call_id), finished_at = now(), lease_until = NULL WHERE id = $1`, [
          id,
          `Claude：${error}`.slice(0, 300),
          aiCallId,
        ]),
      );
    };
    if ("error" in b) {
      await fail(b.error, null);
      continue;
    }
    const system = b.messages.find((m) => m.role === "system")?.content ?? kind.prompt.body;
    const user = b.messages.filter((m) => m.role !== "system").map((m) => m.content).join("\n\n");
    const input = `${user}\n\n答えは次の形の JSON だけにしてください：\n${JSON.stringify(b.format ?? {})}`;
    // 2) Claude に聞く（伏せ字にして。だめなら送らない）
    const r = await claude({ purpose: kind.kind, prompt: { ...kind.prompt, body: system }, input, maxTokens: 4000 });
    if (!r.ok) {
      await fail(r.error, r.aiCallId);
      continue;
    }
    // 3) 事務所の LLM と同じ確かめ方で受け取る
    const accepted = await withActor({ kind: "ai" }, async (c) => {
      await c.query("SAVEPOINT accept_claude");
      try {
        const result = await kind.accept(c, { subjectType: job.subject_type, subjectId: job.subject_id }, jsonOf(r.text));
        if (!result) {
          await c.query("ROLLBACK TO SAVEPOINT accept_claude");
          return null;
        }
        await c.query("RELEASE SAVEPOINT accept_claude");
        await c.query(`UPDATE core.ai_jobs SET status = 'done', result = $2, ai_call_id = $3, finished_at = now(), lease_until = NULL WHERE id = $1`, [
          id,
          JSON.stringify(result),
          r.aiCallId,
        ]);
        return result;
      } catch (e) {
        await c.query("ROLLBACK TO SAVEPOINT accept_claude");
        if (e instanceof AcceptError) return null;
        throw e;
      }
    });
    if (accepted) out.done += 1;
    else await fail("出力の形が決まりと合いません", r.aiCallId);
  }
  return out;
}
