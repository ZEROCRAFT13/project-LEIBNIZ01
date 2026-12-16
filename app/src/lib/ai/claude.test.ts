// Claude API の窓口：記録・伏せ字・送らない場合（テスト用 DB。Claude API はまねる）
import { afterAll, describe, expect, it } from "vitest";
import { callClaude } from "@/lib/ai/claude";
import { getPool, query } from "@/lib/db";

const prompt = { name: "test_claude_window", version: 1, body: "テストの指示" };
const env = { ANTHROPIC_API_KEY: "sk-ant-test-dummy" };
const sent: { headers: Record<string, string>; body: { model: string; system: string; messages: { content: string }[] } }[] = [];
const fake = (status: number, body: unknown) =>
  (async (_: string | URL, init?: RequestInit) => {
    sent.push({ headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
const lastCall = async () =>
  (await query<{ route: string; model: string; model_version: string; purpose: string; contains_pii: boolean; masked: boolean; status: string; error: string | null; output_tokens: number | null; prompt: string }>(
    `SELECT c.route, c.model, c.model_version, c.purpose, c.contains_pii, c.masked, c.status, c.error, c.output_tokens, p.name || ' v' || p.version AS prompt
       FROM core.ai_calls c JOIN core.prompts p ON p.id = c.prompt_id WHERE c.purpose = 'test_claude' ORDER BY c.id DESC LIMIT 1`,
  ))[0];

afterAll(async () => {
  await getPool().end();
});

describe("Claude API の窓口", () => {
  it("鍵がなければ何もしない（記録もしない）", async () => {
    expect(await callClaude({ purpose: "test_claude", prompt, input: "x", maxTokens: 10 }, fake(200, {}), {})).toEqual({
      ok: false,
      error: "Claude API の鍵がない環境です。",
      aiCallId: null,
    });
  });

  it("伏せ字にして送り、モデル（固定の版）・プロンプトの版と一緒に記録する。鍵は見出しだけ", async () => {
    const r = await callClaude(
      { purpose: "test_claude", prompt, input: "広告費 12000円 担当 test@example.jp", maxTokens: 100 },
      fake(200, { content: [{ type: "text", text: "こたえ" }], usage: { output_tokens: 7 } }),
      env,
    );
    expect(r).toMatchObject({ ok: true, text: "こたえ" });
    const s = sent.at(-1)!;
    expect(s.headers).toMatchObject({ "x-api-key": "sk-ant-test-dummy", "anthropic-version": "2023-06-01" });
    expect(s.body).toMatchObject({ model: "claude-sonnet-5-5", system: "テストの指示" });
    expect(s.body.messages[0].content).toBe("広告費 12000円 担当 ［メール］");
    expect(await lastCall()).toEqual({
      route: "claude", model: "claude-sonnet-5-5", model_version: "claude-sonnet-5-5", purpose: "test_claude",
      contains_pii: false, masked: true, status: "ok", error: null, output_tokens: 7, prompt: "test_claude_window v1",
    });
  });

  it("伏せきれないものが残れば送らず blocked として記録する", async () => {
    const n = sent.length;
    const r = await callClaude({ purpose: "test_claude", prompt, input: "様 よろしく", maxTokens: 10 }, fake(200, {}), env);
    expect(r.ok).toBe(false);
    expect(sent.length).toBe(n);
    expect(await lastCall()).toMatchObject({ status: "blocked" });
  });

  it("エラーは記録する（エラーの文に鍵を入れない）", async () => {
    const r = await callClaude({ purpose: "test_claude", prompt, input: "x", maxTokens: 10 }, fake(529, { error: { type: "overloaded_error", message: "Overloaded" } }), env);
    expect(r).toMatchObject({ ok: false, error: "Claude API が 529 を返した（overloaded_error）。" });
    const c = await lastCall();
    expect(c).toMatchObject({ status: "error" });
    expect(JSON.stringify(c)).not.toContain("sk-ant");
  });
});
