import { VERSION, chatOutput, chatRequest, findDigest, gpuShare, shortError, waitMs } from "./lib.mjs";

// ZERO-BIT の AIゲートウェイから仕事を取りに行き、同じサーバーの Ollama で動かして、結果を返す。
// 仕事の中身はメモリの中だけで扱い、ディスクにもログにも書かない。

const OLLAMA_TIMEOUT_MS = 5 * 60_000;
const GATEWAY_TIMEOUT_MS = 30_000;

/** 止める合図で、すぐに起きる待ち */
function abortableSleep(ms, signal) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });
}

export function createWorker(config, { fetch = globalThis.fetch, log = console.log, sleep = abortableSleep, now = () => Date.now() } = {}) {
  let digest = null;
  let digestAt = 0;
  let failures = 0;
  let lastState = "";

  async function call(url, init, timeoutMs) {
    return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  }

  async function modelDigest() {
    if (digest && now() - digestAt < 10 * 60_000) return digest;
    const res = await call(`${config.ollama}/api/tags`, {}, 10_000);
    if (!res.ok) throw new Error(`Ollama に聞けませんでした（${res.status}）`);
    const d = findDigest(await res.json(), config.model);
    if (!d) throw new Error(`Ollama に ${config.model} がありません（ollama pull してください）`);
    digest = d;
    digestAt = now();
    return d;
  }

  /** 使うモデルのうち GPU に載っている割合（聞けなければ null。仕事は止めない） */
  async function gpu() {
    try {
      const res = await call(`${config.ollama}/api/ps`, {}, 5_000);
      return res.ok ? gpuShare(await res.json(), config.model) : null;
    } catch {
      return null;
    }
  }

  async function gateway(path, body) {
    return call(
      `${config.gateway}${path}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      GATEWAY_TIMEOUT_MS,
    );
  }

  function report(state, text) {
    // 同じ状態を何度も書かない（ログを汚さない）
    if (state !== lastState) log(text);
    lastState = state;
  }

  async function runJob(job, d) {
    const started = now();
    let result;
    try {
      const res = await call(`${config.ollama}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(chatRequest(job, config.model)) }, OLLAMA_TIMEOUT_MS);
      if (!res.ok) throw new Error(`Ollama が失敗しました（${res.status}）`);
      const out = chatOutput(await res.json());
      if (!out) throw new Error("Ollama の答えの形がちがいます");
      result = { jobId: job.id, ok: true, output: out.output, outputTokens: out.outputTokens };
    } catch (e) {
      result = { jobId: job.id, ok: false, error: shortError(e) };
    }
    const latencyMs = Math.max(0, Math.round(now() - started));
    const res = await gateway("/api/ai/worker/result", { ...result, latencyMs, model: config.model, digest: d });
    const ack = res.ok ? await res.json() : null;
    log(`仕事 ${job.id}（${job.kind}）：${result.ok ? "できた" : `失敗（${result.error}）`}・${(latencyMs / 1000).toFixed(1)}秒 → ${ack?.status ?? `返せませんでした（${res.status}）`}`);
  }

  /** 1回まわす。次に待つ時間（ミリ秒）を返す */
  async function tick() {
    try {
      const d = await modelDigest();
      const share = await gpu();
      if (share !== null && share < 0.99) report(`offgpu:${Math.round(share * 100)}`, `モデルが GPU に ${Math.round(share * 100)}% しか載っていません（CPU で動くので遅い）。sudo systemctl restart ollama を試してください`);
      const res = await gateway("/api/ai/worker/claim", { model: config.model, digest: d, version: VERSION, gpu: share });
      if (res.status === 401) {
        report("unauthorized", "ZERO-BIT に断られました（合言葉がちがうか、止められています）");
        return waitMs("unauthorized", 0);
      }
      if (!res.ok) throw new Error(`ZERO-BIT が失敗しました（${res.status}）`);
      const body = await res.json();
      failures = 0;
      if (body.status === "job") {
        report("job", "仕事を取りました");
        await runJob(body.job, d);
        return 0;
      }
      if (body.status === "unpinned") report("unpinned", `モデルが固定されていません。ZERO-BIT の設定 →「ローカルLLM」で ${config.model}（${d.slice(0, 12)}）を固定してください`);
      else if (body.status === "model_mismatch") report("model_mismatch", `固定されたモデル（${body.expected?.model} ${String(body.expected?.digest ?? "").slice(0, 12)}）と、このサーバーのモデル（${config.model} ${d.slice(0, 12)}）がちがいます`);
      else report("idle", "仕事を待っています");
      return waitMs(body.status, 0);
    } catch (e) {
      failures += 1;
      digest = null;
      report(`error:${shortError(e)}`, `うまくいきませんでした：${shortError(e)}（${failures}回目）`);
      return waitMs("error", failures);
    }
  }

  async function run(signal) {
    log(`ZERO-BIT worker ${VERSION} を始めます（${config.gateway}、モデル ${config.model}）`);
    while (!signal?.aborted) {
      const ms = await tick();
      if (ms > 0) await sleep(ms, signal);
    }
    log("止めました");
  }

  return { tick, run };
}
