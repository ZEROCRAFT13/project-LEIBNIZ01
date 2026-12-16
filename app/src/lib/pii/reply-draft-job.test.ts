// 返信の下書きをローカルLLMに作らせる（テスト用 DB。worker はまねる。お客様・文面はすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticateWorker, claimJob, enqueueReplyDraft, enqueueReplyDraftsAfterImport, issueWorker, pinWorkerModel, replyDraftJob, submitResult, type Worker } from "@/lib/ai/gateway";
import { getPool, query, withActor } from "@/lib/db";
import { encryptPii, hashPii } from "@/lib/pii/crypto";
import { endPiiPool, piiKeys, withPiiActor } from "@/lib/pii/db";
import { getConversation } from "@/lib/pii/inbox";
import { saveReplyDraft } from "@/lib/pii/reply";

const MODEL = "gemma4:12b-it-q4_K_M";
const hello = { model: MODEL, digest: "a1b2c3d4e5f60011223344", version: "0.3.0", gpu: 1 };
let owner = 0;
let worker: Worker;

async function makeConversation(thread: string, body: string, mgmtNo: string | null): Promise<number> {
  const keys = piiKeys();
  return withPiiActor({ kind: "system" }, async (c) => {
    const unit = mgmtNo ? (await c.query<{ id: number }>(`SELECT id FROM core.units WHERE mgmt_no = $1`, [mgmtNo])).rows[0]?.id : null;
    const conv = (
      await c.query<{ id: number }>(
        `INSERT INTO core.conversations (channel, mailbox, external_thread_id, unit_id, reply_due_at, last_inbound_at) VALUES ('amazon', 'support@zerobit.example', $1, $2, now() + interval '1 day', now()) RETURNING id`,
        [thread, unit ?? null],
      )
    ).rows[0].id;
    await c.query(`INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash) VALUES ($1, $2, $3, $4)`, [
      conv, encryptPii(keys, "電源について"), encryptPii(keys, "dummybuyer11@marketplace.amazon.co.jp"), hashPii(keys, "dummybuyer11@marketplace.amazon.co.jp"),
    ]);
    const m = await c.query<{ id: number }>(
      `INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id) VALUES ($1, 'in', 'customer', 'received', $2) RETURNING id`,
      [conv, `7a${thread.slice(2)}`],
    );
    await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.rows[0].id, encryptPii(keys, body)]);
    return conv;
  });
}

const submit = (jobId: number, output: string) =>
  submitResult(worker, { jobId, ok: true, output, error: null, latencyMs: 1500, outputTokens: 120, model: MODEL, digest: hello.digest });

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await withActor({ kind: "system" }, (c) =>
    c.query(`UPDATE core.ai_jobs SET status = 'failed', error = 'テストの前に片付け', finished_at = now() WHERE status IN ('queued', 'claimed')`),
  );
  const w = await issueWorker(owner, "zc-llm-draft-test");
  if (!w.ok) throw new Error(w.message);
  worker = (await authenticateWorker(w.token))!;
  await claimJob(worker, hello); // モデルを報告する
  await pinWorkerModel(owner, worker.id);
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("返信の下書き（ローカルLLM）", () => {
  it("頼むと仕事が積まれ、worker には店の記録とやり取りを渡す。できた下書きは返信の欄に入り、送らない", async () => {
    const id = await makeConversation("7b00000000000001", "昨日届いたPCの電源が入りません。", "ZB-2608-0077");
    expect(await enqueueReplyDraft({ kind: "user", userId: owner }, id)).toMatchObject({ ok: true, message: expect.stringContaining("頼みました") });
    expect(await enqueueReplyDraft({ kind: "user", userId: owner }, id)).toMatchObject({ ok: true, message: expect.stringContaining("待っています") });
    const claimed = await claimJob(worker, hello);
    if (claimed.status !== "job") throw new Error(claimed.status);
    const job = claimed.job as { id: number; kind: string; messages: { content: string }[] };
    expect(job.kind).toBe("draft_reply");
    expect(job.messages[1].content).toContain("昨日届いたPCの電源が入りません。");
    expect(job.messages[1].content).toContain("管理番号 ZB-2608-0077");
    expect(job.messages[1].content).toContain("保証の期限 2027-08-24");
    expect((await replyDraftJob(id))?.status).toBe("claimed");

    const reply = "お客様\n\nお問い合わせいただき、ありがとうございます。\n電源ケーブルがしっかり挿さっているか、ご確認いただけますでしょうか。\n\nどうぞよろしくお願いいたします。";
    expect(await submit(job.id, JSON.stringify({ reply }))).toEqual({ ok: true, status: "done" });
    const c = await getConversation(id);
    expect(c?.draft).toMatchObject({ status: "draft", byAi: true, text: reply });
    expect(c?.status).toBe("needs_reply"); // 送っていない
    const [j] = await query<{ result: Record<string, unknown>; ai_call_id: number }>(`SELECT result, ai_call_id FROM core.ai_jobs WHERE id = $1`, [job.id]);
    expect(JSON.stringify(j.result)).not.toContain("電源ケーブル"); // 結果に本文は入れない
    expect(j.result).toMatchObject({ saved: true, chars: reply.length });
    const [m] = await query<{ ai_call_id: number; author_kind: string }>(`SELECT ai_call_id, author_kind FROM core.messages WHERE id = $1`, [j.result.messageId]);
    expect(m).toEqual({ ai_call_id: j.ai_call_id, author_kind: "ai_draft" });
    const [call] = await query<{ route: string; contains_pii: boolean; purpose: string }>(`SELECT route, contains_pii, purpose FROM core.ai_calls WHERE id = $1`, [j.ai_call_id]);
    expect(call).toEqual({ route: "local", contains_pii: true, purpose: "draft_reply" });
    // もう下書きがあるので頼めない
    expect(await enqueueReplyDraft({ kind: "user", userId: owner }, id)).toMatchObject({ ok: false, message: expect.stringContaining("もう返信の下書き") });
  });

  it("人が先に下書きを書いたら、作らない（上書きしない）", async () => {
    const id = await makeConversation("7b00000000000002", "保証について教えてください。", null);
    await enqueueReplyDraft({ kind: "system" }, id);
    await saveReplyDraft({ kind: "user", userId: owner }, id, "人が書いた返信です。");
    expect(await claimJob(worker, hello)).toEqual({ status: "idle" });
    expect(await replyDraftJob(id)).toMatchObject({ status: "failed", error: "もう返信の下書きがあります" });
    expect((await getConversation(id))?.draft).toMatchObject({ byAi: false, text: "人が書いた返信です。" });
  });

  it("形のちがう答えは入れない（やり直しになる）。取り込みのあとに、新しい会話の下書きを頼む", async () => {
    const id = await makeConversation("7b00000000000003", "届く日を教えてください。", null);
    expect(await enqueueReplyDraftsAfterImport([id, id])).toBe(1);
    const claimed = await claimJob(worker, hello);
    if (claimed.status !== "job") throw new Error(claimed.status);
    expect(await submit((claimed.job as { id: number }).id, JSON.stringify({ text: "x" }))).toEqual({ ok: true, status: "retry" });
    expect((await getConversation(id))?.draft).toBeNull();
  });
});
