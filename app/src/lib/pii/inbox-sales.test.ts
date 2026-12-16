// 受信箱：営業メールの除外（テスト用 DB。Google と Gmail・worker はまねる。送り主・文面はすべて作ったダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { authenticateWorker, claimJob, enqueueClassifyAfterImport, issueWorker, pinWorkerModel, submitResult, type Worker } from "@/lib/ai/gateway";
import { getPool, query, withActor } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { endPiiPool } from "@/lib/pii/db";
import { getConversation, setConversationStatus } from "@/lib/pii/inbox";
import { importInboxMails } from "@/lib/pii/inbox-import";

const config = gmailConfigFromEnv({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "cs", GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"), AUTH_ALLOWED_DOMAIN: "zerobit.example" })!;
const INBOX = ["info@zerobit.example"];
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const T0 = Date.parse("2026-12-15T01:00:00Z");
type Fake = { id: string; threadId: string; headers: Record<string, string>; body: string };
let fake: Fake[] = [];
const fakeGoogle = (async (input: string | URL) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
  if (url.pathname.endsWith("/messages")) return json({ messages: fake.map((m) => ({ id: m.id, threadId: m.threadId })) });
  const m = fake.find((x) => x.id === url.pathname.split("/").pop());
  if (!m) return json({}, 404);
  return json({
    id: m.id, threadId: m.threadId, internalDate: String(T0),
    payload: { mimeType: "text/plain", headers: Object.entries({ To: "info@zerobit.example", ...m.headers }).map(([name, value]) => ({ name, value })), body: { data: b64(m.body) } },
  });
}) as unknown as typeof fetch;

const MODEL = "gemma4:12b-it-q4_K_M";
const hello = { model: MODEL, digest: "a1b2c3d4e5f60011223344", version: "0.3.0", gpu: 1 };
let owner = 0;
let worker: Worker;
const convOf = async (thread: string) => (await query<{ id: number; status: string; spam_reason: string | null; spam_source: string | null }>(
  `SELECT id, status, spam_reason, spam_source FROM core.conversations WHERE external_thread_id = $1`, [thread]))[0];

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveGmailConnection(owner, config, "1//RT-sales-dummy", "owner@zerobit.example");
  await withActor({ kind: "system" }, async (c) => {
    await c.query(`UPDATE core.ai_jobs SET status = 'failed', error = 'テストの前に片付け', finished_at = now() WHERE status IN ('queued', 'claimed')`);
    await c.query(`UPDATE core.suppliers SET website = 'https://www.dospara-test.example/' WHERE id = (SELECT id FROM core.suppliers ORDER BY id LIMIT 1)`);
  });
  const w = await issueWorker(owner, "zc-llm-sales-test");
  if (!w.ok) throw new Error(w.message);
  worker = (await authenticateWorker(w.token))!;
  await claimJob(worker, hello);
  await pinWorkerModel(owner, worker.id);
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("営業メールの除外", () => {
  it("配信停止の案内がある営業メールはルールで外す。番号・仕入先は残す。迷うものは AI に聞く", async () => {
    fake = [
      { id: "8a00000000000001", threadId: "8b00000000000001", headers: { From: "営業 <sales@ad-agency.example>", Subject: "【ご案内】集客のご提案", "List-Unsubscribe": "<mailto:u@ad-agency.example>" }, body: "SEO で集客。配信停止はこちら" },
      { id: "8a00000000000002", threadId: "8b00000000000002", headers: { From: "sales2@ad-agency.example", Subject: "ご提案", "List-Unsubscribe": "<mailto:u@ad-agency.example>" }, body: "注文 250-1100223-0000077 の件で、配信停止はこちら" },
      { id: "8a00000000000003", threadId: "8b00000000000003", headers: { From: "info@mail.dospara-test.example", Subject: "メルマガ", "List-Unsubscribe": "<mailto:u@x.example>" }, body: "配信停止はこちら" },
      { id: "8a00000000000004", threadId: "8b00000000000004", headers: { From: "tanaka.test@example.jp", Subject: "セミナーのご案内" }, body: "来月のセミナーです。" },
    ];
    const r = await importInboxMails(config, INBOX, { kind: "system" }, "scheduled", 3, fakeGoogle);
    if (!r.ok) throw new Error(r.error);
    expect(r.summary.excluded).toBe(1);
    expect(await convOf("8b00000000000001")).toMatchObject({ status: "spam", spam_reason: "ルール：配信停止の案内があるメール", spam_source: "rule" });
    expect((await convOf("8b00000000000002")).status).toBe("needs_reply"); // 注文番号がある
    expect((await convOf("8b00000000000003")).status).toBe("needs_reply"); // 仕入先
    const borderline = await convOf("8b00000000000004");
    expect(borderline.status).toBe("needs_reply");
    expect(r.classifyIds).toEqual([borderline.id]);
    expect(r.conversationIds).toHaveLength(2);
    const c = await getConversation((await convOf("8b00000000000001")).id);
    expect(c).toMatchObject({ spamReason: "ルール：配信停止の案内があるメール", spamSource: "rule" });
  });

  it("迷うものはローカルLLMが仕分ける：営業なら外し（理由は決まった言葉）、問い合わせなら下書きを頼む", async () => {
    const seminar = await convOf("8b00000000000004");
    expect(await enqueueClassifyAfterImport([seminar.id, seminar.id])).toBe(1);
    expect(await enqueueClassifyAfterImport([seminar.id])).toBe(0); // 1回だけ
    let job = await claimJob(worker, hello);
    if (job.status !== "job") throw new Error(job.status);
    expect((job.job as { kind: string }).kind).toBe("classify_mail");
    expect((job.job as { messages: { content: string }[] }).messages[1].content).toContain("来月のセミナーです。");
    await submitResult(worker, { jobId: (job.job as { id: number }).id, ok: true, output: JSON.stringify({ category: "seminar" }), error: null, latencyMs: 900, outputTokens: 5, model: MODEL, digest: hello.digest });
    expect(await convOf("8b00000000000004")).toMatchObject({ status: "spam", spam_reason: "AI：セミナー・イベントの案内", spam_source: "ai" });

    const other = await convOf("8b00000000000003");
    await enqueueClassifyAfterImport([other.id]);
    job = await claimJob(worker, hello);
    if (job.status !== "job") throw new Error(job.status);
    await submitResult(worker, { jobId: (job.job as { id: number }).id, ok: true, output: JSON.stringify({ category: "inquiry" }), error: null, latencyMs: 900, outputTokens: 5, model: MODEL, digest: hello.digest });
    expect((await convOf("8b00000000000003")).status).toBe("needs_reply");
    const [d] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.ai_jobs WHERE kind = 'draft_reply' AND subject_id = $1 AND status = 'queued'`, [other.id]);
    expect(d.n).toBe(1);
  });

  it("「受信箱に戻す」をした送り主は次から外さない。「迷惑メールにする」をした送り主は次から外す", async () => {
    const actor = { kind: "user" as const, userId: owner };
    const excluded = await convOf("8b00000000000001");
    expect(await setConversationStatus(actor, excluded.id, "needs_reply")).toMatchObject({ ok: true, from: "spam", message: expect.stringContaining("次から除外しません") });
    expect(await convOf("8b00000000000001")).toMatchObject({ status: "needs_reply", spam_reason: null, spam_source: null });
    const normal = await convOf("8b00000000000002");
    expect(await setConversationStatus(actor, normal.id, "spam")).toMatchObject({ ok: true, message: expect.stringContaining("次から除外します") });
    expect(await convOf("8b00000000000002")).toMatchObject({ status: "spam", spam_source: "human", spam_reason: "人が迷惑メールにした" });
    fake = [
      { id: "8a00000000000005", threadId: "8b00000000000005", headers: { From: "営業 <sales@ad-agency.example>", Subject: "再送：集客のご提案", "List-Unsubscribe": "<mailto:u@ad-agency.example>" }, body: "配信停止はこちら" },
      { id: "8a00000000000006", threadId: "8b00000000000006", headers: { From: "sales2@ad-agency.example", Subject: "ごあいさつ" }, body: "よろしくお願いします。" },
    ];
    const r = await importInboxMails(config, INBOX, { kind: "system" }, "scheduled", 3, fakeGoogle);
    if (!r.ok) throw new Error(r.error);
    expect((await convOf("8b00000000000005")).status).toBe("needs_reply"); // 戻した送り主
    expect(await convOf("8b00000000000006")).toMatchObject({ status: "spam", spam_reason: "ルール：前に迷惑メールにした送り主", spam_source: "rule" });
  });
});
