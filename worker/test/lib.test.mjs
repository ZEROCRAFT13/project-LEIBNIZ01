// worker の決め方（ネットにつながない）
import assert from "node:assert/strict";
import { test } from "node:test";
import { chatOutput, chatRequest, findDigest, gpuShare, loadConfig, waitMs } from "../src/lib.mjs";

const TOKEN = "zbw_" + "A".repeat(43);

test("設定：ZERO-BIT の URL は https、合言葉は zbw_、Ollama は同じサーバーの中だけ", () => {
  const c = loadConfig({ ZB_GATEWAY_URL: "https://zerobit.example.run.app/", ZB_WORKER_TOKEN: TOKEN });
  assert.deepEqual(c, { gateway: "https://zerobit.example.run.app", token: TOKEN, ollama: "http://127.0.0.1:11434", model: "gemma4:12b-it-q4_K_M" });
  assert.throws(() => loadConfig({ ZB_GATEWAY_URL: "http://zerobit.example", ZB_WORKER_TOKEN: TOKEN }), /https/);
  assert.throws(() => loadConfig({ ZB_GATEWAY_URL: "https://zerobit.example", ZB_WORKER_TOKEN: "abc" }), /ZB_WORKER_TOKEN/);
  assert.throws(() => loadConfig({ ZB_GATEWAY_URL: "https://zerobit.example", ZB_WORKER_TOKEN: TOKEN, OLLAMA_URL: "http://192.168.40.41:11434" }), /同じサーバー/);
  // 合言葉はエラーの文に入らない
  try {
    loadConfig({ ZB_GATEWAY_URL: "x", ZB_WORKER_TOKEN: TOKEN });
  } catch (e) {
    assert.ok(!String(e.message).includes(TOKEN));
  }
});

test("Ollama の一覧から、使うモデルの ID を探す", () => {
  const tags = { models: [{ name: "gemma4:26b-a4b-it-q4_K_M", digest: "b".repeat(64) }, { name: "gemma4:12b-it-q4_K_M", digest: "a".repeat(64) }] };
  assert.equal(findDigest(tags, "gemma4:12b-it-q4_K_M"), "a".repeat(64));
  assert.equal(findDigest(tags, "qwen3.5:27b"), null);
  assert.equal(findDigest(null, "x"), null);
});

test("仕事を Ollama の /api/chat にする。モデルがちがう仕事は動かさない", () => {
  const job = {
    id: 1,
    kind: "ping",
    model: "gemma4:12b-it-q4_K_M",
    messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }],
    format: { type: "object" },
    think: false,
    keep_alive: "24h",
    options: { temperature: 0, num_ctx: 8192 },
  };
  assert.deepEqual(chatRequest(job, "gemma4:12b-it-q4_K_M"), {
    model: "gemma4:12b-it-q4_K_M",
    messages: job.messages,
    format: { type: "object" },
    think: false,
    keep_alive: "24h",
    options: { temperature: 0, num_ctx: 8192 },
    stream: false,
  });
  assert.throws(() => chatRequest({ ...job, model: "other" }, "gemma4:12b-it-q4_K_M"));
  // 書類の写真は images をそのまま渡す。base64 でないものは断る
  const withImage = { ...job, messages: [{ role: "user", content: "u", images: ["aGVsbG8="] }] };
  assert.deepEqual(chatRequest(withImage, "gemma4:12b-it-q4_K_M").messages, [{ role: "user", content: "u", images: ["aGVsbG8="] }]);
  assert.throws(() => chatRequest({ ...job, messages: [{ role: "user", content: "u", images: ["not base64!"] }] }, "gemma4:12b-it-q4_K_M"));
  assert.deepEqual(chatOutput({ message: { content: '{"category":"delivery"}' }, eval_count: 9 }), { output: '{"category":"delivery"}', outputTokens: 9 });
  assert.equal(chatOutput({}), null);
});

test("待ち時間：仕事がなければ5秒、固定待ちは1分、断られたら5分、失敗が続けば長く（最大5分）", () => {
  assert.equal(waitMs("idle", 0), 5000);
  assert.equal(waitMs("model_mismatch", 0), 60000);
  assert.equal(waitMs("unauthorized", 0), 300000);
  assert.equal(waitMs("error", 1), 5000);
  assert.equal(waitMs("error", 3), 20000);
  assert.equal(waitMs("error", 20), 300000);
});

test("GPU に載っている割合：使うモデルの size_vram ÷ size。載っていなければ null", () => {
  const ps = { models: [{ name: "gemma4:12b-it-q4_K_M", size: 6700, size_vram: 6700 }, { name: "other", size: 100, size_vram: 0 }] };
  assert.equal(gpuShare(ps, "gemma4:12b-it-q4_K_M"), 1);
  assert.equal(gpuShare({ models: [{ name: "gemma4:12b-it-q4_K_M", size: 6700, size_vram: 0 }] }, "gemma4:12b-it-q4_K_M"), 0);
  assert.equal(gpuShare(ps, "qwen"), null);
  assert.equal(gpuShare(null, "x"), null);
});
