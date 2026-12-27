import { createHash, randomBytes } from "node:crypto";

// Gmail（Google Workspace の仕入れ用のアドレス）を読むための OAuth と API の呼び出し。DB を使わないので、そのままテストできる。
//   ・ログインと同じ Google の OAuth クライアントを使い、gmail.readonly（読む）と gmail.send（受信箱の返信を送る）を頼む。会社のドメインのアカウントだけ
//   ・リフレッシュトークンは ZERO-BIT が暗号化して保存する（鍵は GMAIL_TOKEN_KEY。Secret Manager）
//   ・トークン・メールの本文はログやエラーの文に出さない

export const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
/** 受信箱の返信を送る許可（人が「承認して送る」を押したときだけ使う） */
export const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
export const GMAIL_STATE_COOKIE = "zb_gmail_state";

export type Fetch = typeof fetch;

export type GmailConfig = {
  clientId: string;
  clientSecret: string;
  tokenKey: Buffer;
  appUrl: string;
  /** 会社の Workspace のドメイン（AUTH_ALLOWED_DOMAIN） */
  domain: string;
  /** つないでよいアドレス（GMAIL_ADDRESS）。空なら会社のドメインのどれでも */
  allowedAddress: string | null;
  /** このあて先に届いたメールだけを読む（GMAIL_TO。別名のアドレスなど）。空なら全部 */
  toAddress: string | null;
};

export function gmailConfigFromEnv(env: Record<string, string | undefined> = process.env): GmailConfig | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const keyRaw = env.GMAIL_TOKEN_KEY?.trim();
  const domain = env.AUTH_ALLOWED_DOMAIN?.trim().toLowerCase();
  const appUrl = (env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  if (!clientId || !clientSecret || !keyRaw || !domain) return null;
  const tokenKey = Buffer.from(keyRaw, "base64");
  if (tokenKey.length !== 32) return null;
  const address = env.GMAIL_ADDRESS?.trim().toLowerCase() || null;
  if (address && !address.endsWith(`@${domain}`)) return null; // 会社のドメインの外は読まない
  const to = env.GMAIL_TO?.trim().toLowerCase() || null;
  if (to && !/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(to)) return null; // 書き間違いなら読まない
  return { clientId, clientSecret, tokenKey, appUrl, domain, allowedAddress: address, toAddress: to };
}

export function gmailRedirectUri(config: Pick<GmailConfig, "appUrl">): string {
  return `${config.appUrl}/settings/gmail/callback`;
}

/** つないでよいアドレスか（会社のドメインで、決めていればそのアドレスだけ） */
export function addressAllowed(config: Pick<GmailConfig, "domain" | "allowedAddress">, email: string): boolean {
  const e = email.toLowerCase();
  if (!e.endsWith(`@${config.domain}`)) return false;
  return config.allowedAddress === null || config.allowedAddress === e;
}

export type GmailStart = { state: string; verifier: string };

export function newGmailStart(): GmailStart {
  const r = () => randomBytes(32).toString("base64url");
  return { state: r(), verifier: r() };
}

/** 同意の画面の URL：読む・送る権限、オフライン（リフレッシュトークンをもらう）、毎回同意を出す */
export function gmailAuthorizeUrl(config: GmailConfig, start: GmailStart): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: gmailRedirectUri(config),
    response_type: "code",
    scope: `${GMAIL_SCOPE} ${GMAIL_SEND_SCOPE} email`,
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "false",
    state: start.state,
    code_challenge: createHash("sha256").update(start.verifier).digest("base64url"),
    code_challenge_method: "S256",
    hd: config.domain,
  });
  if (config.allowedAddress) params.set("login_hint", config.allowedAddress);
  return `${GOOGLE_AUTHORIZE_URL}?${params}`;
}

export class GmailError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly needsReauth = false,
  ) {
    super(message);
  }
}

type TokenReply = { access_token?: unknown; refresh_token?: unknown; scope?: unknown; error?: unknown };

async function tokenRequest(config: GmailConfig, form: Record<string, string>, f: Fetch): Promise<TokenReply> {
  let res: Response;
  try {
    res = await f(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ ...form, client_id: config.clientId, client_secret: config.clientSecret }),
      cache: "no-store",
    });
  } catch {
    throw new GmailError("Google につながりませんでした。", null);
  }
  const body = (await res.json().catch(() => ({}))) as TokenReply;
  if (!res.ok) {
    const reauth = body.error === "invalid_grant" || res.status === 401;
    throw new GmailError(`Google のトークン窓口が ${res.status} を返しました${reauth ? "（つなぎ直しが要ります）" : ""}。`, res.status, reauth);
  }
  return body;
}

/** 同意のあとのコードをトークンに替える。読むだけの権限がもらえなかったら断る */
export async function exchangeGmailCode(config: GmailConfig, code: string, start: GmailStart, f: Fetch = fetch) {
  const b = await tokenRequest(
    config,
    { grant_type: "authorization_code", code, redirect_uri: gmailRedirectUri(config), code_verifier: start.verifier },
    f,
  );
  if (typeof b.access_token !== "string" || typeof b.refresh_token !== "string") {
    throw new GmailError("Google からトークンがもらえませんでした。", null);
  }
  if (typeof b.scope !== "string" || !b.scope.split(" ").includes(GMAIL_SCOPE)) {
    throw new GmailError("メールを読む権限が許可されませんでした（同意の画面ですべてにチェックを入れてください）。", null);
  }
  // 送信の許可は、外してもよい（そのときは受信箱から送れない）
  return { accessToken: b.access_token, refreshToken: b.refresh_token, canSend: b.scope.split(" ").includes(GMAIL_SEND_SCOPE) };
}

/** リフレッシュトークンからアクセストークンを取る（1時間）。新しいリフレッシュトークンが来れば返す */
export async function refreshGmailToken(config: GmailConfig, refreshToken: string, f: Fetch = fetch) {
  const b = await tokenRequest(config, { grant_type: "refresh_token", refresh_token: refreshToken }, f);
  if (typeof b.access_token !== "string") throw new GmailError("Google からアクセストークンがもらえませんでした。", null);
  return { accessToken: b.access_token, refreshToken: typeof b.refresh_token === "string" ? b.refresh_token : null };
}

/** Gmail を読む（GET だけ） */
export async function gmailGet(accessToken: string, path: string, query: Record<string, string>, f: Fetch = fetch): Promise<unknown> {
  if (!/^\/(profile|messages(\/[0-9a-f]{8,32}(\/attachments\/[\w-]+)?)?|settings\/sendAs)$/.test(path)) throw new GmailError("Gmail の呼び先の形がちがいます。", null);
  const qs = new URLSearchParams(query).toString();
  let res: Response;
  try {
    res = await f(`${GMAIL_API}${path}${qs ? `?${qs}` : ""}`, { headers: { Authorization: `Bearer ${accessToken}` }, cache: "no-store" });
  } catch {
    throw new GmailError("Gmail につながりませんでした。", null);
  }
  if (!res.ok) {
    throw new GmailError(
      res.status === 403 ? "Gmail に断られました（403：権限か、Gmail API が有効になっていない）。" : `Gmail への問い合わせに失敗しました（${res.status}）。`,
      res.status,
      res.status === 401,
    );
  }
  return res.json();
}

/**
 * 新しいメールを探す条件：最近 days 日、送信・下書き・迷惑メール・ゴミ箱を除く。
 * あて先を決めていれば、そのあて先（別名のアドレスなど）に届いたものだけ（ほかのメールは開かない）
 */
export function newMailQuery(days: number, to: string | null = null): string {
  return `newer_than:${days}d -in:sent -in:drafts -in:spam -in:trash${to ? ` to:${to}` : ""}`;
}

/**
 * メールを送る（受信箱の返信。人が「承認して送る」を押したときだけ呼ぶ。ルール4）。raw は MIME の文字列。
 * 送れたら Gmail のメッセージの ID を返す。Gmail に断られたとき（4xx・5xx）は sent: false、つながらず分からないときは例外
 */
export async function gmailSend(
  accessToken: string,
  raw: string,
  threadId: string | null,
  f: Fetch = fetch,
): Promise<{ sent: true; id: string } | { sent: false; status: number; message: string }> {
  let res: Response;
  try {
    res = await f(`${GMAIL_API}/messages/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw: Buffer.from(raw, "utf8").toString("base64url"), ...(threadId ? { threadId } : {}) }),
      cache: "no-store",
    });
  } catch {
    throw new GmailError("Gmail につながりませんでした（送れたか分かりません）。", null);
  }
  if (!res.ok) {
    const message =
      res.status === 403
        ? "Gmail に断られました（送信の許可がありません。設定 → Gmail でつなぎ直してください）。"
        : res.status === 401
          ? "Gmail のつなぎ直しが要ります。"
          : `Gmail が送信を受け付けませんでした（${res.status}）。`;
    return { sent: false, status: res.status, message };
  }
  const b = (await res.json().catch(() => ({}))) as { id?: unknown };
  const id = typeof b.id === "string" ? b.id : "";
  if (!/^[0-9a-f]{8,32}$/.test(id)) throw new GmailError("Gmail の返事から送ったメールの ID が読めませんでした。", null);
  return { sent: true, id };
}
