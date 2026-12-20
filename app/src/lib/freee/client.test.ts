// freee の接続（DB を使わない部分）。鍵・トークンはテスト用のでたらめな値
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  companyAllowed,
  countFreeeMasters,
  decryptToken,
  encryptToken,
  exchangeFreeeCode,
  freeeAuthorizeUrl,
  freeeConfigFromEnv,
  freeeConfigProblem,
  FreeeError,
  shownCompanyId,
  refreshFreeeToken,
} from "@/lib/freee/client";

const key = randomBytes(32);
const config = { clientId: "test-client", clientSecret: "test-secret", tokenKey: key, appUrl: "https://app.example.jp" };

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const r = responses.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("設定", () => {
  it("3つそろい、鍵が32バイトのときだけ使える。APP_URL の最後の / は取る", () => {
    const env = { FREEE_CLIENT_ID: "a", FREEE_CLIENT_SECRET: "b", FREEE_TOKEN_KEY: key.toString("base64"), APP_URL: "https://x.jp/" };
    expect(freeeConfigFromEnv(env)).toMatchObject({ clientId: "a", clientSecret: "b", appUrl: "https://x.jp" });
    expect(freeeConfigFromEnv({ ...env, FREEE_TOKEN_KEY: randomBytes(16).toString("base64") })).toBeNull();
    expect(freeeConfigFromEnv({ ...env, FREEE_CLIENT_SECRET: "" })).toBeNull();
  });

  it("つないでよい事業所（FREEE_COMPANY_ID）：決めていればその事業所だけ。書き間違いならつながない", () => {
    const env = { FREEE_CLIENT_ID: "a", FREEE_CLIENT_SECRET: "b", FREEE_TOKEN_KEY: key.toString("base64") };
    const c = freeeConfigFromEnv({ ...env, FREEE_COMPANY_ID: " 12977266 " })!;
    expect(c.allowedCompanyId).toBe(12977266);
    expect(companyAllowed(c, 12977266)).toBe(true);
    expect(companyAllowed(c, 1111)).toBe(false);
    const open = freeeConfigFromEnv({ ...env, FREEE_COMPANY_ID: "" })!;
    expect(open.allowedCompanyId).toBeNull();
    expect(companyAllowed(open, 1111)).toBe(true);
    expect(freeeConfigFromEnv({ ...env, FREEE_COMPANY_ID: "ZERO-BIT" })).toBeNull();
  });

  it("使えない理由：鍵がない・FREEE_COMPANY_ID の書き方が違う（ハイフン入りなど）を分ける", () => {
    const env = { FREEE_CLIENT_ID: "a", FREEE_CLIENT_SECRET: "b", FREEE_TOKEN_KEY: key.toString("base64") };
    expect(freeeConfigProblem({ ...env, FREEE_COMPANY_ID: "12977266" })).toBeNull();
    expect(freeeConfigProblem({ ...env, FREEE_COMPANY_ID: "123-456-7890" })).toBe("bad_company_id");
    expect(freeeConfigProblem({ ...env, FREEE_COMPANY_ID: "１２３" })).toBe("bad_company_id");
    expect(freeeConfigProblem({ ...env, FREEE_CLIENT_SECRET: "", FREEE_COMPANY_ID: "123-456" })).toBe("missing_keys");
    expect(freeeConfigProblem({})).toBe("missing_keys");
  });

  it("画面に出す事業所 ID は半角数字だけ（15けたまで）", () => {
    expect(shownCompanyId("12977266")).toBe("12977266");
    expect(shownCompanyId("<b>1</b>")).toBeNull();
    expect(shownCompanyId("1234567890123456")).toBeNull();
    expect(shownCompanyId(["1"])).toBeNull();
    expect(shownCompanyId(undefined)).toBeNull();
  });

  it("同意の画面の URL：事業所を選ばせ、戻り先は /settings/freee/callback", () => {
    const u = new URL(freeeAuthorizeUrl(config, "STATE123"));
    expect(u.origin + u.pathname).toBe("https://accounts.secure.freee.co.jp/public_api/authorize");
    expect(Object.fromEntries(u.searchParams)).toEqual({
      response_type: "code",
      client_id: "test-client",
      redirect_uri: "https://app.example.jp/settings/freee/callback",
      state: "STATE123",
      prompt: "select_company",
    });
  });
});

describe("トークンの暗号化", () => {
  it("同じ鍵なら戻せる。毎回ちがう暗号文になる。鍵がちがう・壊れていれば null", () => {
    const a = encryptToken(key, "refresh-abc");
    const b = encryptToken(key, "refresh-abc");
    expect(a).toMatch(/^v1:[A-Za-z0-9_-]+$/);
    expect(a).not.toBe(b);
    expect(decryptToken(key, a)).toBe("refresh-abc");
    expect(decryptToken(randomBytes(32), a)).toBeNull();
    expect(decryptToken(key, `${a.slice(0, -2)}xx`)).toBeNull();
    expect(decryptToken(key, "plain")).toBeNull();
  });
});

describe("トークンの取得・更新", () => {
  it("コードをトークンに替える（事業所 ID つき）。送るのはフォームの形", async () => {
    const { f, calls } = fakeFetch([{ status: 200, body: { access_token: "AT1", refresh_token: "RT1", company_id: 1234567 } }]);
    expect(await exchangeFreeeCode(config, "CODE", f)).toEqual({ accessToken: "AT1", refreshToken: "RT1", companyId: 1234567 });
    expect(calls[0].url).toBe("https://accounts.secure.freee.co.jp/public_api/token");
    const body = new URLSearchParams(String(calls[0].init?.body));
    expect(Object.fromEntries(body)).toMatchObject({
      grant_type: "authorization_code",
      code: "CODE",
      redirect_uri: "https://app.example.jp/settings/freee/callback",
      client_id: "test-client",
    });
  });

  it("使えないリフレッシュトークンは invalid_grant（つなぎ直しが要る）。エラーの文にトークンを出さない", async () => {
    const { f } = fakeFetch([{ status: 401, body: { error: "invalid_grant", error_description: "RT-OLD is invalid" } }]);
    const e = await refreshFreeeToken(config, "RT-OLD", f).catch((x) => x);
    expect(e).toBeInstanceOf(FreeeError);
    expect(e.needsReauth).toBe(true);
    expect(e.message).not.toContain("RT-OLD");
    expect(e.message).not.toContain("test-secret");
  });

  it("接続の確認で勘定科目と口座の数を数える。403 は権限か回数の問題として伝える", async () => {
    const { f, calls } = fakeFetch([
      { status: 200, body: { account_items: [{ id: 1 }, { id: 2 }] } },
      { status: 200, body: { walletables: [{ id: 9 }] } },
    ]);
    expect(await countFreeeMasters("AT", 1234567, f)).toEqual({ accountItems: 2, walletables: 1 });
    expect(calls[0].url).toBe("https://api.freee.co.jp/api/1/account_items?company_id=1234567");
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Bearer AT");
    const denied = fakeFetch([{ status: 403, body: {} }]);
    await expect(countFreeeMasters("AT", 1, denied.f)).rejects.toThrow("403");
    // freee の説明があれば、どの呼び出しかと一緒に添える
    const why = fakeFetch([{ status: 403, body: { status_code: 403, errors: [{ type: "status", messages: ["このアプリにはこの操作の権限がありません。"] }] } }]);
    await expect(countFreeeMasters("AT", 1, why.f)).rejects.toThrow(/403・account_items：このアプリにはこの操作の権限がありません。/);
  });
});
