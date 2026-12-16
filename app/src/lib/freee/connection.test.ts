// freee との接続を DB に持つ（テスト用 DB。freee はまねる）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { decryptToken } from "@/lib/freee/client";
import { disconnectFreee, freeeKeepalive, getFreeeAccess, getFreeeConnection, saveFreeeConnection } from "@/lib/freee/connection";

const config = { clientId: "c", clientSecret: "s", tokenKey: randomBytes(32), appUrl: "https://app.example.jp" };
let owner: number;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

/** トークンの取得先をまねる。順に返す */
function fakeToken(bodies: { status: number; body: unknown }[]) {
  const sent: string[] = [];
  const f = (async (_url: string, init?: RequestInit) => {
    sent.push(new URLSearchParams(String(init?.body)).get("refresh_token") ?? "");
    const r = bodies.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as unknown as typeof fetch;
  return { f, sent };
}

const storedToken = async () => {
  const [r] = await query<{ enc: string }>(
    `SELECT t.refresh_token_enc AS enc FROM auth.freee_tokens t JOIN core.freee_connections c ON c.id = t.connection_id WHERE c.status <> 'disconnected'`,
  );
  return r ? decryptToken(config.tokenKey, r.enc) : null;
};

describe("freee との接続（テスト用 DB）", () => {
  it("つなぐとトークンを暗号化して保存し、使うたびに新しいリフレッシュトークンに置き換える", async () => {
    await saveFreeeConnection(owner, config, { accessToken: "AT0", refreshToken: "RT0", companyId: 111 }, 111, "テスト事業所");
    expect(await getFreeeConnection()).toMatchObject({ companyId: 111, companyName: "テスト事業所", status: "active" });
    expect(await storedToken()).toBe("RT0");

    const { f, sent } = fakeToken([
      { status: 200, body: { access_token: "AT1", refresh_token: "RT1" } },
      { status: 200, body: { access_token: "AT2", refresh_token: "RT2-plain-refresh-token" } },
    ]);
    expect(await getFreeeAccess(config, { kind: "system" }, f)).toEqual({ ok: true, access: { accessToken: "AT1", companyId: 111 } });
    expect(await getFreeeAccess(config, { kind: "system" }, f)).toMatchObject({ ok: true, access: { accessToken: "AT2" } });
    expect(sent).toEqual(["RT0", "RT1"]); // 古いトークンを二度使わない
    expect(await storedToken()).toBe("RT2-plain-refresh-token");
    // DB にはトークンがそのまま入っていない（暗号文がたまたま短い文字を含むことはあるので、長い文字で確かめる）
    const [raw] = await query<{ enc: string }>(`SELECT refresh_token_enc AS enc FROM auth.freee_tokens`);
    expect(raw.enc).not.toContain("plain-refresh-token");
  });

  it("つなぎ直しが要るとき（invalid_grant）は needs_reauth にし、毎日の更新で ToDo を出す。つなぎ直すと閉じる", async () => {
    const bad = fakeToken([{ status: 400, body: { error: "invalid_grant" } }]);
    const r = await freeeKeepalive(config, bad.f);
    expect(r).toMatchObject({ ok: false, connected: true });
    expect((await getFreeeConnection())?.status).toBe("needs_reauth");
    const open = async () =>
      (await query<{ status: string }>(`SELECT status FROM core.tasks WHERE source_ref = 'sync:freee' ORDER BY id DESC LIMIT 1`))[0]?.status;
    expect(await open()).toBe("todo");
    // つなぎ直しを待つ間は freee に問い合わせない
    const none = fakeToken([]);
    expect(await getFreeeAccess(config, { kind: "system" }, none.f)).toMatchObject({ ok: false, needsReauth: true });
    expect(none.sent).toEqual([]);

    await saveFreeeConnection(owner, config, { accessToken: "AT9", refreshToken: "RT9", companyId: 222 }, 222, "つなぎ直した事業所");
    expect(await getFreeeConnection()).toMatchObject({ companyId: 222, status: "active" });
    expect(await open()).toBe("done");
    expect(await query(`SELECT 1 FROM core.freee_connections WHERE status <> 'disconnected'`)).toHaveLength(1);
  });

  it("この環境でつないでよい事業所でなければ、freee に問い合わせずに断る", async () => {
    const f = fakeToken([]);
    expect(await getFreeeAccess({ ...config, allowedCompanyId: 999 }, { kind: "system" }, f.f)).toMatchObject({
      ok: false,
      needsReauth: true,
      error: expect.stringContaining("つないでよい事業所ではありません"),
    });
    expect(f.sent).toEqual([]);
  });

  it("鍵が変わって読めないトークンは、つなぎ直しが要る扱いにする", async () => {
    const other = { ...config, tokenKey: randomBytes(32) };
    const f = fakeToken([]);
    expect(await getFreeeAccess(other, { kind: "system" }, f.f)).toMatchObject({ ok: false, needsReauth: true });
    expect(f.sent).toEqual([]);
  });

  it("解除するとトークンを消し、つないでいない状態で毎日の更新は何もしない", async () => {
    expect(await disconnectFreee(owner)).toBe(true);
    expect(await getFreeeConnection()).toBeNull();
    expect(await query(`SELECT 1 FROM auth.freee_tokens`)).toHaveLength(0);
    const f = fakeToken([]);
    expect(await freeeKeepalive(config, f.f)).toEqual({ ok: true, connected: false, error: undefined });
    expect(await disconnectFreee(owner)).toBe(false);
  });
});
