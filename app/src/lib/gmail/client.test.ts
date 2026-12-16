// Gmail の OAuth と API（DB を使わない部分。鍵・トークンはでたらめな値）
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  addressAllowed,
  exchangeGmailCode,
  GMAIL_SCOPE,
  GMAIL_SEND_SCOPE,
  gmailAuthorizeUrl,
  gmailConfigFromEnv,
  gmailGet,
  newGmailStart,
  newMailQuery,
  refreshGmailToken,
} from "@/lib/gmail/client";

const key = randomBytes(32).toString("base64");
const env = { GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", GMAIL_TOKEN_KEY: key, AUTH_ALLOWED_DOMAIN: "example.jp", APP_URL: "https://app.example.jp/" };
const config = gmailConfigFromEnv(env)!;
const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

describe("設定", () => {
  it("鍵がそろえば使える。アドレスを決めるなら会社のドメインだけ", () => {
    expect(config).toMatchObject({ appUrl: "https://app.example.jp", domain: "example.jp", allowedAddress: null });
    expect(gmailConfigFromEnv({ ...env, GMAIL_TOKEN_KEY: "" })).toBeNull();
    expect(gmailConfigFromEnv({ ...env, GMAIL_ADDRESS: "Shiire@Example.jp" })?.allowedAddress).toBe("shiire@example.jp");
    expect(gmailConfigFromEnv({ ...env, GMAIL_ADDRESS: "me@gmail.com" })).toBeNull();
  });

  it("つないでよいアドレス", () => {
    expect(addressAllowed(config, "shiire@example.jp")).toBe(true);
    expect(addressAllowed(config, "me@gmail.com")).toBe(false);
    const only = { ...config, allowedAddress: "shiire@example.jp" };
    expect(addressAllowed(only, "SHIIRE@example.jp")).toBe(true);
    expect(addressAllowed(only, "other@example.jp")).toBe(false);
  });

  it("同意の画面：読む・送る（受信箱の返信）・オフライン・会社のドメイン・PKCE", () => {
    const u = new URL(gmailAuthorizeUrl(config, { state: "S", verifier: "V" }));
    expect(u.searchParams.get("scope")).toBe(`${GMAIL_SCOPE} ${GMAIL_SEND_SCOPE} email`);
    expect(u.searchParams.get("access_type")).toBe("offline");
    expect(u.searchParams.get("hd")).toBe("example.jp");
    expect(u.searchParams.get("redirect_uri")).toBe("https://app.example.jp/settings/gmail/callback");
    expect(u.searchParams.get("code_challenge_method")).toBe("S256");
    expect(newGmailStart().state).not.toBe(newGmailStart().state);
  });
});

describe("トークン", () => {
  const start = { state: "S", verifier: "V" };
  it("読む権限が許可されていれば、トークンを返す。送る権限があるかも返す（外してもよい）", async () => {
    expect(await exchangeGmailCode(config, "CODE", start, reply(200, { access_token: "AT", refresh_token: "RT", scope: `email ${GMAIL_SCOPE}` }))).toEqual({
      accessToken: "AT",
      refreshToken: "RT",
      canSend: false,
    });
    expect(
      await exchangeGmailCode(config, "CODE", start, reply(200, { access_token: "AT", refresh_token: "RT", scope: `email ${GMAIL_SCOPE} ${GMAIL_SEND_SCOPE}` })),
    ).toMatchObject({ canSend: true });
  });

  it("読む権限のチェックを外されたら断る。エラーの文にトークンを出さない", async () => {
    await expect(exchangeGmailCode(config, "CODE", start, reply(200, { access_token: "AT", refresh_token: "RT", scope: "email" }))).rejects.toThrow("権限");
    const e = await refreshGmailToken(config, "RT-SECRET", reply(400, { error: "invalid_grant" })).catch((x) => x);
    expect(e.needsReauth).toBe(true);
    expect(e.message).not.toContain("RT-SECRET");
    expect(e.message).not.toContain("csecret");
  });

  it("更新で新しいリフレッシュトークンが来なければ null", async () => {
    expect(await refreshGmailToken(config, "RT", reply(200, { access_token: "AT2" }))).toEqual({ accessToken: "AT2", refreshToken: null });
  });
});

describe("Gmail を読む", () => {
  it("決めた呼び先だけ。403 は権限か API の有効化", async () => {
    await expect(gmailGet("AT", "/messages/../settings", {}, reply(200, {}))).rejects.toThrow("形");
    await expect(gmailGet("AT", "/messages", {}, reply(403, {}))).rejects.toThrow("403");
    expect(await gmailGet("AT", "/profile", {}, reply(200, { emailAddress: "shiire@example.jp" }))).toEqual({ emailAddress: "shiire@example.jp" });
  });

  it("探す条件。あて先（別名のアドレス）を決めれば、そのあて先のメールだけ", () => {
    expect(newMailQuery(3)).toBe("newer_than:3d -in:sent -in:drafts -in:spam -in:trash");
    expect(newMailQuery(3, "support@example.jp")).toBe("newer_than:3d -in:sent -in:drafts -in:spam -in:trash to:support@example.jp");
    expect(gmailConfigFromEnv({ ...env, GMAIL_TO: " Support@Example.jp " })?.toAddress).toBe("support@example.jp");
    expect(gmailConfigFromEnv({ ...env, GMAIL_TO: "support example" })).toBeNull();
  });
});
