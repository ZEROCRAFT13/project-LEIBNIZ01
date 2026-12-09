// AIゲートウェイ（テスト用 DB。worker はまねる。入力は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import {
  authenticateWorker,
  claimJob,
  enqueuePing,
  issueWorker,
  listRecentJobs,
  listWorkers,
  localHealth,
  pinWorkerModel,
  revokeWorker,
  submitResult,
  type Worker,
} from "@/lib/ai/gateway";

const MODEL = "gemma4:12b-it-q4_K_M";
const DIGEST = "a1b2c3d4e5f6";
const hello = { model: MODEL, digest: `${DIGEST}0011223344`, version: "0.1.0", gpu: 1 };
let owner: number;
let token: string;
let worker: Worker;

const result = (jobId: number, output: string, ok = true) =>
  submitResult(worker, { jobId, ok, output, error: ok ? null : "ollama: timeout", latencyMs: 812, outputTokens: 9, model: MODEL, digest: hello.digest });

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("AIゲートウェイ", () => {
  it("worker を登録すると合言葉を1回だけ返し、DB にはハッシュだけが残る", async () => {
    const r = await issueWorker(owner, "zc-llm01");
    if (!r.ok) throw new Error(r.message);
    token = r.token;
    expect(await issueWorker(owner, "zc-llm01")).toMatchObject({ ok: false });
    const [row] = await query<{ token_sha256: string }>(`SELECT token_sha256 FROM core.ai_workers WHERE name = 'zc-llm01'`);
    expect(row.token_sha256).not.toContain(token.slice(4, 20));
    worker = (await authenticateWorker(token))!;
    expect(worker.name).toBe("zc-llm01");
    expect(await authenticateWorker("zbw_" + "x".repeat(43))).toBeNull();
  });

  it("モデルを固定するまでは仕事を渡さない。来たこととモデルの報告は残る", async () => {
    await enqueuePing(owner);
    expect(await claimJob(worker, hello)).toEqual({ status: "unpinned" });
    const w = (await listWorkers()).find((x) => x.name === "zc-llm01")!;
    expect(w).toMatchObject({ lastModel: MODEL, lastModelDigest: hello.digest, lastVersion: "0.1.0" });
    expect(w.lastSeenAt).not.toBeNull();
    expect(await pinWorkerModel(owner, w.id)).toMatchObject({ ok: true });
  });

  it("固定したモデルとちがう worker には仕事を渡さない", async () => {
    expect(await claimJob(worker, { ...hello, model: "gemma4:26b-a4b-it-q4_K_M" })).toMatchObject({ status: "model_mismatch" });
    expect(await claimJob(worker, { ...hello, digest: "ffffffffffff" })).toMatchObject({ status: "model_mismatch" });
  });

  it("動作確認の仕事を取ると、Ollama への指示（考えない・載せたまま・読める長さ8192・JSON の形）が来る。読み込みの対象外の仕事は渡さない", async () => {
    await query(`INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, priority) VALUES ('read_document', 'local', 'document', 999999, 1000)`);
    const r = await claimJob(worker, hello);
    if (r.status !== "job") throw new Error(r.status);
    expect(r.job).toMatchObject({
      kind: "ping",
      model: MODEL,
      think: false,
      keep_alive: "24h",
      options: { temperature: 0, num_ctx: 8192 },
      format: { properties: { category: { enum: ["delivery", "defect", "return", "other"] } } },
    });
    const messages = r.job.messages as { role: string; content: string }[];
    expect(messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(await claimJob(worker, hello)).toEqual({ status: "idle" });

    expect(await result(r.job.id as number, JSON.stringify({ category: "delivery" }))).toEqual({ ok: true, status: "done" });
    const [job] = (await listRecentJobs()).filter((j) => j.id === r.job.id);
    expect(job).toMatchObject({ status: "done", result: { category: "delivery", correct: true }, latencyMs: 812, model: MODEL });
    const [call] = await query<{ route: string; model_version: string; purpose: string; contains_pii: boolean; prompt: string; input_sha256: string }>(
      `SELECT c.route, c.model_version, c.purpose, c.contains_pii, p.name || ' v' || p.version AS prompt, c.input_sha256
         FROM core.ai_calls c JOIN core.prompts p ON p.id = c.prompt_id WHERE c.purpose = 'ping' ORDER BY c.id DESC LIMIT 1`,
    );
    expect(call).toMatchObject({ route: "local", model_version: hello.digest, purpose: "ping", contains_pii: false, prompt: "ping_classify v1" });
    expect(call.input_sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("出力の形がちがう・worker で失敗したときは、3回までやり直して、だめなら失敗にする。終わった仕事に結果は返せない", async () => {
    await enqueuePing(owner);
    let r = await claimJob(worker, hello);
    if (r.status !== "job") throw new Error(r.status);
    const id = r.job.id as number;
    expect(await result(id, "ちがう形")).toEqual({ ok: true, status: "retry" });
    r = await claimJob(worker, hello);
    expect(await result(id, JSON.stringify({ category: "unknown" }))).toEqual({ ok: true, status: "retry" });
    r = await claimJob(worker, hello);
    expect(await result(id, "", false)).toEqual({ ok: true, status: "failed" });
    expect((await listRecentJobs()).find((j) => j.id === id)).toMatchObject({ status: "failed", error: "ollama: timeout", attempts: 3 });
    expect(await result(id, JSON.stringify({ category: "delivery" }))).toMatchObject({ ok: false });
  });

  it("仕事が待っているのに worker が来なければ「止まっている」。止めた worker は通さない", async () => {
    await enqueuePing(owner);
    await query(`UPDATE core.ai_jobs SET created_at = now() - interval '30 minutes' WHERE kind = 'ping' AND status = 'queued'`);
    expect((await localHealth()).stale).toBe(false); // さっき来たばかり
    await query(`UPDATE core.ai_workers SET last_seen_at = now() - interval '30 minutes'`);
    expect(await localHealth()).toMatchObject({ stale: true, waiting: 1 });
    // 来ていても、GPU に全部載っていなければ知らせる（報告がないときは前の値のまま）
    expect((await localHealth()).offGpu).toEqual([]);
    expect(await claimJob(worker, { ...hello, gpu: 0 })).toMatchObject({ status: "job" });
    expect((await localHealth()).offGpu).toEqual([{ name: "zc-llm01", share: 0 }]);
    await claimJob(worker, { ...hello, gpu: null });
    expect((await localHealth()).offGpu).toEqual([{ name: "zc-llm01", share: 0 }]);
    await claimJob(worker, hello);
    expect((await localHealth()).offGpu).toEqual([]);
    expect(await revokeWorker(owner, worker.id)).toMatchObject({ ok: true });
    expect(await authenticateWorker(token)).toBeNull();
  });
});
