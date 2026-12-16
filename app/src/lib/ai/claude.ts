import "server-only";
import { claudeRequestBody, CLAUDE_API, CLAUDE_MODEL, ANTHROPIC_VERSION, maskForClaude, parseClaudeResponse, sha256 } from "@/lib/ai/claude-calc";
import { promptId } from "@/lib/ai/gateway";
import type { Prompt } from "@/lib/ai/jobs";
import { withActor, type Actor } from "@/lib/db";

// Claude API の窓口（AI ゲートウェイの Claude 側。仕様書 7章、CLAUDE.md ルール3）。
//   ・個人情報を含まない分析・計画・改善案だけに使う。呼ぶ側も個人情報を入れないが、ここで必ず伏せ字の確認を通す
//   ・伏せ字にしても個人情報らしいものが残れば送らない（記録は blocked）
//   ・呼び出しはすべて core.ai_calls に、モデル（固定の版）・プロンプトの版・入力のハッシュと一緒に残す。入力そのものは残さない
//   ・鍵は ANTHROPIC_API_KEY（本番は Secret Manager の anthropic-api-key）。ないときは何もしない

type Fetch = typeof fetch;

export function claudeReady(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.ANTHROPIC_API_KEY?.trim());
}

export type ClaudeResult = { ok: true; text: string; aiCallId: number } | { ok: false; error: string; aiCallId: number | null };

export async function callClaude(
  args: { purpose: string; prompt: Prompt; input: string; maxTokens: number; actor?: Actor },
  f: Fetch = fetch,
  env: Record<string, string | undefined> = process.env,
): Promise<ClaudeResult> {
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (!key) return { ok: false, error: "Claude API の鍵がない環境です。", aiCallId: null };
  const actor = args.actor ?? { kind: "ai" as const };
  const m = maskForClaude(args.input);
  const record = (status: "ok" | "error" | "blocked", latencyMs: number | null, error: string | null, outputTokens: number | null) =>
    withActor(actor, async (c) => {
      const r = await c.query<{ id: number }>(
        `INSERT INTO core.ai_calls (route, model, model_version, prompt_id, purpose, contains_pii, masked, status, input_sha256, latency_ms, error, output_tokens)
         VALUES ('claude', $1, $1, $2, $3, false, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [CLAUDE_MODEL, await promptId(c, args.prompt), args.purpose, m.masked, status, sha256(m.text), latencyMs, error, outputTokens],
      );
      return r.rows[0].id;
    });

  if (!m.safe) {
    const id = await record("blocked", null, "伏せ字にしても個人情報らしいものが残ったので送らなかった", null);
    return { ok: false, error: "個人情報らしいものが残ったので、Claude には送りませんでした。", aiCallId: id };
  }
  const started = Date.now();
  let res: Response;
  try {
    res = await f(CLAUDE_API, {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
      body: JSON.stringify(claudeRequestBody(args.prompt.body, m.text, args.maxTokens)),
      signal: AbortSignal.timeout(90_000),
      cache: "no-store",
    });
  } catch {
    const id = await record("error", Date.now() - started, "Claude API につながらなかった", null);
    return { ok: false, error: "Claude API につながりませんでした。", aiCallId: id };
  }
  const latency = Date.now() - started;
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    // エラーの文に鍵は入らない（Anthropic の type と message だけ）
    const e = (body as { error?: { type?: unknown; message?: unknown } } | null)?.error;
    const msg = `Claude API が ${res.status} を返した${typeof e?.type === "string" ? `（${e.type}）` : ""}`;
    const id = await record("error", latency, msg, null);
    return { ok: false, error: `${msg}。`, aiCallId: id };
  }
  const parsed = parseClaudeResponse(body);
  if (!parsed) {
    const id = await record("error", latency, "返事の形が読めなかった", null);
    return { ok: false, error: "Claude API の返事が読めませんでした。", aiCallId: id };
  }
  const id = await record("ok", latency, null, parsed.outputTokens);
  return { ok: true, text: parsed.text, aiCallId: id };
}
