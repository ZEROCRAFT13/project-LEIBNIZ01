// AIゲートウェイの決め方（DB を使わないので、そのままテストできる）。
//   ・worker の合言葉：ランダムな文字列。DB には SHA-256 だけを残す
//   ・worker が取りに来たときの報告（モデル名・ID・worker の版）の形を確かめる
//   ・ローカルのモデルは、代表が固定した名前と ID に合う worker だけに仕事を渡す
//   ・Ollama の呼び方（考える部分を切る・モデルを載せたまま・読める長さ 8192・揺らぎなし）はここで決めて worker に渡す

import { createHash, randomBytes } from "node:crypto";

export const WORKER_TOKEN_PREFIX = "zbw_";
export const LEASE_MINUTES = 10;
export const MAX_ATTEMPTS = 3;
/** GPU に載っている割合がこれより小さければ「GPU で動いていない」とみる（一部でも CPU だと、とても遅い） */
export const GPU_SHARE_OK = 0.99;

/** これより長く来なければ「ローカルLLMが止まっている」とみる */
export const WORKER_STALE_MINUTES = 10;

export function newWorkerToken(): string {
  return WORKER_TOKEN_PREFIX + randomBytes(32).toString("base64url");
}

export function tokenSha256(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Authorization: Bearer zbw_... から合言葉を取り出す（形がちがえば null） */
export function bearerToken(header: string | null): string | null {
  const m = header?.match(/^Bearer\s+(zbw_[A-Za-z0-9_-]{43})$/);
  return m ? m[1] : null;
}

export function parseWorkerName(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(v)) return { ok: false, message: "名前は英小文字・数字・ハイフンで2〜41文字にしてください（例：zc-llm01）。" };
  return { ok: true, value: v };
}

/** gpu：使うモデルのうち GPU に載っている割合（0〜1。モデルがまだ載っていなければ null） */
export type WorkerHello = { model: string; digest: string; version: string; gpu: number | null };

/** worker の報告。digest は Ollama の ID（16進。ollama list の12文字か、全体の64文字） */
export function parseWorkerHello(body: unknown): WorkerHello | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  const model = typeof b.model === "string" ? b.model.trim() : "";
  const digest = typeof b.digest === "string" ? b.digest.trim().toLowerCase().replace(/^sha256:/, "") : "";
  const version = typeof b.version === "string" ? b.version.trim() : "";
  if (!/^[A-Za-z0-9._:/-]{1,100}$/.test(model)) return null;
  if (!/^[0-9a-f]{12,64}$/.test(digest)) return null;
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(version)) return null;
  const g = b.gpu;
  const gpu = typeof g === "number" && Number.isFinite(g) && g >= 0 && g <= 1 ? Math.round(g * 1000) / 1000 : null;
  return { model, digest, version, gpu };
}

/** 固定したモデルに合うか。ID は短い形（12文字）でも長い形でも、頭がそろえば同じとみる */
export function modelMatches(pin: { model: string; digest: string }, hello: { model: string; digest: string }): boolean {
  if (pin.model !== hello.model) return false;
  const [a, b] = pin.digest.length <= hello.digest.length ? [pin.digest, hello.digest] : [hello.digest, pin.digest];
  return a.length >= 12 && b.startsWith(a);
}

/**
 * worker に渡す Ollama の呼び方。stop：モデルの「話し終わり」の印（Muse Glimmer の <|eot|> など）。
 * Ollama がモデルの印を知らないと、答えの後ろに印の文字が付いて JSON として読めなくなるため、ここで止める
 */
export const OLLAMA_OPTIONS = {
  think: false,
  keep_alive: "24h",
  options: { temperature: 0, num_ctx: 8192, stop: ["<|eot|>", "<|eot_id|>", "<|end_of_text|>", "<|im_end|>"] },
} as const;

/** モデルの答えを JSON として読む。前後の「話し終わり」の印・```json の囲み・余計な文字は外す。読めなければ例外 */
export function parseModelOutput(raw: string): unknown {
  const s = raw.replace(/<\|[a-z_]{2,20}\|>/gi, "").trim();
  try {
    return JSON.parse(s);
  } catch {
    const a = s.indexOf("{");
    const b = s.lastIndexOf("}");
    if (a < 0 || b <= a) throw new Error("JSON がない");
    return JSON.parse(s.slice(a, b + 1));
  }
}

/** 入力のハッシュ（中身は残さず、同じ入力かだけ分かるように） */
export function inputSha256(messages: { role: string; content: string }[]): string {
  return createHash("sha256").update(JSON.stringify(messages), "utf8").digest("hex");
}

/** worker の版が、ある版以上か（例：画像を読む仕事は 0.3.0 以上） */
export function versionAtLeast(version: string, min: string): boolean {
  const a = version.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const b = min.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

/** 画像を渡す仕事を受け取れる worker の版 */
export const MIN_VERSION_FOR_IMAGES = "0.3.0";
