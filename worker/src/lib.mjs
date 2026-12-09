// worker の決め方（ネットにつながないので、そのままテストできる）。
// 仕事の中身（入力・出力）はディスクにもログにも書かない。ログに出すのは仕事の番号・種類・結果の状態・かかった時間だけ。

export const VERSION = "0.3.0";

/** 環境変数から設定を読む。足りなければ理由を投げる（合言葉そのものはメッセージに入れない） */
export function loadConfig(env) {
  const gateway = (env.ZB_GATEWAY_URL ?? "").replace(/\/+$/, "");
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(gateway) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(gateway)) {
    throw new Error("ZB_GATEWAY_URL を https://… で入れてください（ZERO-BIT の URL。末尾の / はなし）");
  }
  const token = env.ZB_WORKER_TOKEN ?? "";
  if (!/^zbw_[A-Za-z0-9_-]{43}$/.test(token)) throw new Error("ZB_WORKER_TOKEN の形がちがいます（ZERO-BIT の設定 →「ローカルLLM」で出した zbw_… ）");
  const ollama = (env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/+$/, "");
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(ollama)) throw new Error("OLLAMA_URL は同じサーバーの中（http://127.0.0.1:11434）にしてください");
  const model = env.ZB_MODEL ?? "gemma4:12b-it-q4_K_M";
  if (!/^[A-Za-z0-9._:/-]{1,100}$/.test(model)) throw new Error("ZB_MODEL の形がちがいます");
  return { gateway, token, ollama, model };
}

/** Ollama の /api/tags から、使うモデルの ID（digest）を探す */
export function findDigest(tags, model) {
  const m = (tags?.models ?? []).find((x) => x?.name === model || x?.model === model);
  const d = typeof m?.digest === "string" ? m.digest.toLowerCase().replace(/^sha256:/, "") : "";
  return /^[0-9a-f]{12,64}$/.test(d) ? d : null;
}

/** Ollama の /api/ps から、使うモデルのうち GPU に載っている割合（0〜1）。載っていなければ null */
export function gpuShare(ps, model) {
  const m = (ps?.models ?? []).find((x) => x?.name === model || x?.model === model);
  if (!m || !Number.isFinite(m.size) || m.size <= 0 || !Number.isFinite(m.size_vram)) return null;
  return Math.max(0, Math.min(1, m.size_vram / m.size));
}

/** ゲートウェイから受け取った仕事を、Ollama の /api/chat の中身にする（流さずに1回で受け取る） */
export function chatRequest(job, model) {
  if (job.model !== model) throw new Error("仕事のモデルが、この worker のモデルとちがいます");
  if (!Array.isArray(job.messages) || job.messages.length === 0) throw new Error("仕事の形がちがいます");
  return {
    model,
    messages: job.messages.map((m) => {
      const msg = { role: m.role, content: m.content };
      // 書類の写真などは base64 の文字列で受け取り、そのまま Ollama に渡す（ディスクには書かない）
      if (Array.isArray(m.images) && m.images.length > 0) {
        if (!m.images.every((x) => typeof x === "string" && /^[A-Za-z0-9+/=]+$/.test(x))) throw new Error("仕事の画像の形がちがいます");
        msg.images = m.images;
      }
      return msg;
    }),
    format: job.format,
    think: job.think ?? false,
    keep_alive: job.keep_alive ?? "24h",
    options: job.options ?? {},
    stream: false,
  };
}

/** Ollama の答えから、出力の文字列と書いたトークン数を取り出す */
export function chatOutput(body) {
  const content = body?.message?.content;
  if (typeof content !== "string") return null;
  return { output: content, outputTokens: Number.isInteger(body.eval_count) ? body.eval_count : null };
}

/** 仕事がないとき・失敗が続くときの待ち時間（ミリ秒）。失敗が続くほど長く、最大5分 */
export function waitMs(state, failures) {
  if (state === "idle") return 5_000;
  if (state === "unpinned" || state === "model_mismatch") return 60_000;
  if (state === "unauthorized") return 300_000;
  return Math.min(5_000 * 2 ** Math.max(0, failures - 1), 300_000);
}

/** ログに出してよい短い説明（Ollama などのエラーの文から、改行を取って短くする。中身は入らない） */
export function shortError(e) {
  const s = e instanceof Error ? e.message : String(e);
  return s.replace(/\s+/g, " ").slice(0, 200);
}
