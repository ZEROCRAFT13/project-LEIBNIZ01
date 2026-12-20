import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// freee との接続（OAuth 2.0）と、freee 会計 API の呼び出し。DB を使わないので、そのままテストできる。
//   認可の画面：https://accounts.secure.freee.co.jp/public_api/authorize（prompt=select_company で事業所を1つ選ばせる）
//   トークン：  https://accounts.secure.freee.co.jp/public_api/token
//     アクセストークンは6時間。リフレッシュトークンは90日で、一度使うと新しいものに置き換わる（古いものは使えない）
//   API：       https://api.freee.co.jp
// 鍵（クライアントシークレット）とトークンは、ログやエラーの文に出さない。

export const FREEE_AUTHORIZE_URL = "https://accounts.secure.freee.co.jp/public_api/authorize";
export const FREEE_TOKEN_URL = "https://accounts.secure.freee.co.jp/public_api/token";
export const FREEE_API = "https://api.freee.co.jp";
/** 接続を始めたときの使い捨ての値を入れる Cookie */
export const FREEE_STATE_COOKIE = "zb_freee_state";

export type FreeeConfig = {
  clientId: string;
  clientSecret: string;
  tokenKey: Buffer;
  appUrl: string;
  /** この環境でつないでよい事業所の ID（FREEE_COMPANY_ID）。空ならどれでも（手元の開発用） */
  allowedCompanyId?: number | null;
};

/** 環境変数から設定を読む。どれかが欠けていれば null（freee はつながない） */
export function freeeConfigFromEnv(env: Record<string, string | undefined> = process.env): FreeeConfig | null {
  const clientId = env.FREEE_CLIENT_ID?.trim();
  const clientSecret = env.FREEE_CLIENT_SECRET?.trim();
  const keyRaw = env.FREEE_TOKEN_KEY?.trim();
  const appUrl = (env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  if (!clientId || !clientSecret || !keyRaw) return null;
  const tokenKey = Buffer.from(keyRaw, "base64");
  if (tokenKey.length !== 32) return null;
  const company = env.FREEE_COMPANY_ID?.trim() ?? "";
  if (company !== "" && !/^\d{1,15}$/.test(company)) return null; // 書き間違いなら、つながない
  const allowedCompanyId = company === "" ? null : Number(company);
  return { clientId, clientSecret, tokenKey, appUrl, allowedCompanyId };
}

/**
 * 設定が使えないときの理由（画面で正しく案内するため）。
 * 鍵が欠けている → "missing_keys"、FREEE_COMPANY_ID の書き方が違う → "bad_company_id"、使える → null
 */
export function freeeConfigProblem(env: Record<string, string | undefined> = process.env): "missing_keys" | "bad_company_id" | null {
  if (freeeConfigFromEnv(env)) return null;
  const withoutCompany = { ...env, FREEE_COMPANY_ID: "" };
  return freeeConfigFromEnv(withoutCompany) ? "bad_company_id" : "missing_keys";
}

/** 画面に出してよい形の事業所 ID（半角数字だけ・15けたまで）。それ以外は null */
export function shownCompanyId(v: unknown): string | null {
  return typeof v === "string" && /^\d{1,15}$/.test(v) ? v : null;
}

export function freeeRedirectUri(config: Pick<FreeeConfig, "appUrl">): string {
  return `${config.appUrl}/settings/freee/callback`;
}

export function newFreeeState(): string {
  return randomBytes(32).toString("base64url");
}

export function freeeAuthorizeUrl(config: FreeeConfig, state: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: freeeRedirectUri(config),
    state,
    prompt: "select_company",
  });
  return `${FREEE_AUTHORIZE_URL}?${q}`;
}

// ---------- トークンの暗号化（AES-256-GCM。形は v1:<base64url(iv 12 | tag 16 | 暗号文)>） ----------

export function encryptToken(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url")}`;
}

/** 鍵が違う・壊れているときは null */
export function decryptToken(key: Buffer, enc: string): string | null {
  if (!enc.startsWith("v1:")) return null;
  try {
    const raw = Buffer.from(enc.slice(3), "base64url");
    if (raw.length < 29) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ---------- トークンの取得・更新 ----------

export type FreeeTokens = { accessToken: string; refreshToken: string; companyId: number | null };

export class FreeeError extends Error {
  constructor(
    message: string,
    /** invalid_grant など（つなぎ直しが要る） */
    readonly code: string | null,
    readonly status: number | null,
  ) {
    super(message);
    this.name = "FreeeError";
  }
  /** リフレッシュトークンが使えない（期限切れ・使用済み・接続の解除）。つなぎ直しが要る */
  get needsReauth(): boolean {
    return this.code === "invalid_grant" || this.status === 401;
  }
}

export type Fetch = typeof fetch;

async function tokenRequest(config: FreeeConfig, body: Record<string, string>, f: Fetch): Promise<FreeeTokens> {
  let res: Response;
  try {
    res = await f(FREEE_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ ...body, client_id: config.clientId, client_secret: config.clientSecret }),
    });
  } catch {
    throw new FreeeError("freee につながりませんでした。", null, null);
  }
  const json = (await res.json().catch(() => ({}))) as {
    access_token?: unknown;
    refresh_token?: unknown;
    company_id?: unknown;
    error?: unknown;
  };
  if (!res.ok || typeof json.access_token !== "string" || typeof json.refresh_token !== "string") {
    const code = typeof json.error === "string" ? json.error.slice(0, 40) : null;
    throw new FreeeError(`freee のトークンを取れませんでした（${res.status}${code ? ` ${code}` : ""}）。`, code, res.status);
  }
  const companyId = Number(json.company_id);
  return {
    accessToken: json.access_token,
    refreshToken: json.refresh_token,
    companyId: Number.isSafeInteger(companyId) && companyId > 0 ? companyId : null,
  };
}

export function exchangeFreeeCode(config: FreeeConfig, code: string, f: Fetch = fetch): Promise<FreeeTokens> {
  return tokenRequest(config, { grant_type: "authorization_code", code, redirect_uri: freeeRedirectUri(config) }, f);
}

export function refreshFreeeToken(config: FreeeConfig, refreshToken: string, f: Fetch = fetch): Promise<FreeeTokens> {
  return tokenRequest(config, { grant_type: "refresh_token", refresh_token: refreshToken }, f);
}

// ---------- 会計 API（読むだけ） ----------

export async function freeeGet(accessToken: string, path: string, query: Record<string, string>, f: Fetch = fetch): Promise<unknown> {
  if (!/^\/api\/1\/[a-z_/0-9]+$/.test(path)) throw new FreeeError("freee の呼び先の形がちがいます。", null, null);
  let res: Response;
  try {
    res = await f(`${FREEE_API}${path}?${new URLSearchParams(query)}`, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json"},
    });
  } catch {
    throw new FreeeError("freee につながりませんでした。", null, null);
  }
  if (!res.ok) {
    // どの呼び出しが、freee のどんな説明で断られたかを添える（原因を探せるように。トークンなどは入らない）
    const detail = await freeeErrorDetail(res);
    const where = path.replace(/^\/api\/1\//, "");
    throw new FreeeError(
      res.status === 403
        ? `freee に断られました（403・${where}${detail ? `：${detail}` : ""}）。アプリの権限が足りないか、呼び出しが多すぎます。`
        : `freee への問い合わせに失敗しました（${res.status}・${where}${detail ? `：${detail}` : ""}）。`,
      null,
      res.status,
    );
  }
  return res.json();
}

/** freee のエラーの説明（errors[].messages）を短くつなげる。読めなければ空 */
async function freeeErrorDetail(res: Response): Promise<string> {
  try {
    const j = (await res.json()) as { errors?: { messages?: unknown }[]; message?: unknown };
    const msgs = (j.errors ?? []).flatMap((e) => (Array.isArray(e.messages) ? e.messages : [])).filter((m): m is string => typeof m === "string");
    if (msgs.length === 0 && typeof j.message === "string") msgs.push(j.message);
    return msgs.join(" ").replace(/\s+/g, " ").slice(0, 200);
  } catch {
    return "";
  }
}

/**
 * freee に書く（取引の登録）。人が画面で確かめて押したときだけ呼ぶ（ルール4）。
 * 送れたか分からない失敗（つながらない・5xx）は uncertain: true にして、二重に送らないようにする
 */
export async function freeePost(
  accessToken: string,
  path: string,
  body: unknown,
  f: Fetch = fetch,
): Promise<{ ok: true; body: unknown } | { ok: false; status: number | null; uncertain: boolean; message: string }> {
  if (!/^\/api\/1\/[a-z_/0-9]+$/.test(path)) throw new FreeeError("freee の呼び先の形がちがいます。", null, null);
  let res: Response;
  try {
    res = await f(`${FREEE_API}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: null, uncertain: true, message: "freee につながりませんでした（登録されたか分かりません）。" };
  }
  if (res.ok) return { ok: true, body: await res.json() };
  // freee のエラーの説明（messages）は短く添える。トークンなどは入らない
  const detail = await freeeErrorDetail(res);
  const uncertain = res.status >= 500;
  return {
    ok: false,
    status: res.status,
    uncertain,
    message: `freee に登録できませんでした（${res.status}${detail ? `：${detail}` : ""}）${uncertain ? "。登録されたか分かりません" : ""}。`,
  };
}

/** 事業所の名前 */
export async function getFreeeCompanyName(accessToken: string, companyId: number, f: Fetch = fetch): Promise<string> {
  const body = (await freeeGet(accessToken, `/api/1/companies/${companyId}`, {}, f)) as {
    company?: { display_name?: unknown; name?: unknown };
  };
  const name = body.company?.display_name ?? body.company?.name;
  return typeof name === "string" && name.trim() ? name.trim().slice(0, 200) : `事業所 ${companyId}`;
}

/** 接続の確認：勘定科目と口座の数 */
export async function countFreeeMasters(
  accessToken: string,
  companyId: number,
  f: Fetch = fetch,
): Promise<{ accountItems: number; walletables: number }> {
  const q = { company_id: String(companyId) };
  const a = (await freeeGet(accessToken, "/api/1/account_items", q, f)) as { account_items?: unknown[] };
  const w = (await freeeGet(accessToken, "/api/1/walletables", q, f)) as { walletables?: unknown[] };
  return { accountItems: a.account_items?.length ?? 0, walletables: w.walletables?.length ?? 0 };
}

/** この環境でつないでよい事業所か（決めていなければ、どれでもよい） */
export function companyAllowed(config: Pick<FreeeConfig, "allowedCompanyId">, companyId: number): boolean {
  return config.allowedCompanyId == null || config.allowedCompanyId === companyId;
}
