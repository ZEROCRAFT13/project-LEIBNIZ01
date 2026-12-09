// worker の流れ（ZERO-BIT と Ollama はまねる。仕事の中身はダミー）
import assert from "node:assert/strict";
import { test } from "node:test";
import { createWorker } from "../src/worker.mjs";

const config = { gateway: "https://zerobit.example", token: "zbw_" + "A".repeat(43), ollama: "http://127.0.0.1:11434", model: "gemma4:12b-it-q4_K_M" };
const DIGEST = "a".repeat(64);
const SECRET_INPUT = "ダミーのお客様 見本太郎 090-0000-0000";

function fake(claimReplies, { ollamaStatus = 200, gpuVram = 100 } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url, body, auth: init?.headers?.Authorization });
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status });
    if (url.endsWith("/api/tags")) return json({ models: [{ name: config.model, digest: `sha256:${DIGEST}` }] });
    if (url.endsWith("/api/ps")) return json({ models: [{ name: config.model, size: 100, size_vram: gpuVram }] });
    if (url.endsWith("/api/ai/worker/claim")) {
      const r = claimReplies.shift() ?? { status: "idle" };
      return r === 401 ? new Response("Unauthorized", { status: 401 }) : json(r);
    }
    if (url.endsWith("/api/chat")) return ollamaStatus === 200 ? json({ message: { content: '{"category":"delivery"}' }, eval_count: 7 }) : json({ error: "x" }, ollamaStatus);
    if (url.endsWith("/api/ai/worker/result")) return json({ ok: true, status: "done" });
    return json({}, 404);
  };
  const logs = [];
  let t = 0;
  const w = createWorker(config, { fetch, log: (s) => logs.push(s), sleep: async () => {}, now: () => (t += 450) });
  return { w, calls, logs };
}

const job = {
  id: 42,
  kind: "ping",
  model: config.model,
  messages: [{ role: "system", content: "分類して" }, { role: "user", content: SECRET_INPUT }],
  format: { type: "object" },
  think: false,
  keep_alive: "24h",
  options: { temperature: 0, num_ctx: 8192 },
};

test("仕事を取り、Ollama で動かして結果を返す。モデルの ID と版を報告し、合言葉を付ける", async () => {
  const { w, calls, logs } = fake([{ status: "job", job }]);
  assert.equal(await w.tick(), 0);
  const claim = calls.find((c) => c.url.endsWith("/claim"));
  assert.deepEqual(claim.body, { model: config.model, digest: DIGEST, version: "0.2.0", gpu: 1 });
  assert.equal(claim.auth, `Bearer ${config.token}`);
  const chat = calls.find((c) => c.url.endsWith("/api/chat"));
  assert.equal(chat.url, "http://127.0.0.1:11434/api/chat");
  assert.equal(chat.body.think, false);
  assert.equal(chat.body.stream, false);
  const result = calls.find((c) => c.url.endsWith("/result")).body;
  assert.deepEqual({ ...result, latencyMs: undefined }, {
    jobId: 42,
    ok: true,
    output: '{"category":"delivery"}',
    outputTokens: 7,
    latencyMs: undefined,
    model: config.model,
    digest: DIGEST,
  });
  // ログに仕事の中身（入力・出力）と合言葉は出ない
  const all = logs.join("\n");
  assert.ok(!all.includes("見本太郎"));
  assert.ok(!all.includes("delivery"));
  assert.ok(!all.includes(config.token));
  assert.match(all, /仕事 42（ping）：できた/);
});

test("Ollama が失敗したら、失敗として返す（中身は送らない）", async () => {
  const { w, calls } = fake([{ status: "job", job }], { ollamaStatus: 500 });
  await w.tick();
  const result = calls.find((c) => c.url.endsWith("/result")).body;
  assert.equal(result.ok, false);
  assert.match(result.error, /500/);
  assert.equal(result.output, undefined);
});

test("仕事がなければ待つ。モデルが固定されていない・ちがう・合言葉がちがうときは長めに待ち、同じことを何度もログに書かない", async () => {
  const { w, logs } = fake(["idle", "idle"].map((s) => ({ status: s })).concat([{ status: "unpinned" }, { status: "unpinned" }, 401]));
  assert.equal(await w.tick(), 5000);
  assert.equal(await w.tick(), 5000);
  assert.equal(await w.tick(), 60000);
  assert.equal(await w.tick(), 60000);
  assert.equal(await w.tick(), 300000);
  assert.equal(logs.filter((l) => l.includes("待っています")).length, 1);
  assert.equal(logs.filter((l) => l.includes("固定されていません")).length, 1);
  assert.ok(logs.some((l) => l.includes("断られました")));
});

test("ZERO-BIT につながらなければ、失敗が続くほど長く待つ", async () => {
  let n = 0;
  const w = createWorker(config, {
    fetch: async (url) => {
      if (url.endsWith("/api/tags")) return new Response(JSON.stringify({ models: [{ name: config.model, digest: DIGEST }] }));
      if (url.endsWith("/claim")) n += 1;
      throw new Error("ECONNREFUSED");
    },
    log: () => {},
    sleep: async () => {},
  });
  assert.equal(await w.tick(), 5000);
  assert.equal(await w.tick(), 10000);
  assert.equal(await w.tick(), 20000);
  assert.equal(n, 3);
});

test("モデルが GPU に載っていなければ、割合を報告し、ログで知らせる（仕事は止めない）", async () => {
  const { w, calls, logs } = fake([{ status: "idle" }], { gpuVram: 0 });
  assert.equal(await w.tick(), 5000);
  assert.equal(calls.find((c) => c.url.endsWith("/claim")).body.gpu, 0);
  assert.ok(logs.some((l) => l.includes("GPU に 0%")));
});
