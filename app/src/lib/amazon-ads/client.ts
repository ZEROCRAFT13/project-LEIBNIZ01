import "server-only";
import { gunzipSync } from "node:zlib";
import { ADS_API, ADS_TOKEN_URL, adsRedirectUri, campaignReportRequest, type AdProduct, type AdsConfig } from "@/lib/amazon-ads/calc";

// Amazon 広告 API の呼び出し（極東の窓口）。トークン・コードはログにもエラーの文にも出さない。
// 読むだけ：プロファイルの一覧と、レポートを頼む・状態を見る・できあがったものを取る。

export type Fetch = typeof fetch;

export class AdsError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly needsReauth = false,
  ) {
    super(message);
  }
}

type TokenReply = { access_token?: unknown; refresh_token?: unknown; error?: unknown };

async function tokenRequest(config: AdsConfig, form: Record<string, string>, f: Fetch): Promise<TokenReply> {
  let res: Response;
  try {
    res = await f(ADS_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      body: new URLSearchParams({ ...form, client_id: config.clientId, client_secret: config.clientSecret }),
      cache: "no-store",
    });
  } catch {
    throw new AdsError("Amazon のトークン窓口につながりませんでした。", null);
  }
  const body = (await res.json().catch(() => ({}))) as TokenReply;
  if (!res.ok) {
    const reauth = body.error === "invalid_grant" || res.status === 401;
    throw new AdsError(`Amazon のトークン窓口が ${res.status} を返しました${reauth ? "（つなぎ直しが要ります）" : ""}。`, res.status, reauth);
  }
  return body;
}

export async function exchangeAdsCode(config: AdsConfig, code: string, f: Fetch = fetch) {
  const b = await tokenRequest(config, { grant_type: "authorization_code", code, redirect_uri: adsRedirectUri(config) }, f);
  if (typeof b.access_token !== "string" || typeof b.refresh_token !== "string") throw new AdsError("Amazon からトークンがもらえませんでした。", null);
  return { accessToken: b.access_token, refreshToken: b.refresh_token };
}

export async function refreshAdsToken(config: AdsConfig, refreshToken: string, f: Fetch = fetch) {
  const b = await tokenRequest(config, { grant_type: "refresh_token", refresh_token: refreshToken }, f);
  if (typeof b.access_token !== "string") throw new AdsError("Amazon からアクセストークンがもらえませんでした。", null);
  return { accessToken: b.access_token, refreshToken: typeof b.refresh_token === "string" ? b.refresh_token : null };
}

type Call = { accessToken: string; clientId: string; profileId?: string };

/** 呼んでよい先（読むだけのもの）。これ以外には送らない */
const ALLOWED_PATHS = [
  /^\/v2\/profiles$/,
  /^\/reporting\/reports(\/[A-Za-z0-9-]{8,80})?$/,
  /^\/adsApi\/v1\/query\/(campaigns|adGroups|ads|targets)$/,
  /^\/sd\/(campaigns|adGroups|productAds|targets)$/,
  /^\/sp\/targets\/keywords\/recommendations$/,
  /^\/sp\/targets\/products\/recommendations$/,
  /^\/sp\/targets\/categories\/recommendations$/,
  /^\/brands$/,
  /^\/(sp|sb|sd)\/campaigns\/budget\/usage$/,
  /^\/assets\/search$/,
];

/** 広告を変える呼び先（承認した変更案の反映だけが使う） */
const WRITE_PATHS: { method: "POST" | "PUT"; path: RegExp }[] = [
  { method: "POST", path: /^\/adsApi\/v1\/update\/campaigns$/ },
  { method: "POST", path: /^\/adsApi\/v1\/delete\/campaigns$/ },
  { method: "PUT", path: /^\/sd\/campaigns$/ },
  { method: "POST", path: /^\/adsApi\/v1\/(update|create)\/targets$/ },
  { method: "POST", path: /^\/adsApi\/v1\/create\/(campaigns|adGroups|ads)$/ },
  { method: "POST", path: /^\/sd\/(campaigns|adGroups|productAds|targets)$/ },
  { method: "PUT", path: /^\/sd\/targets$/ },
];

async function adsFetch(
  call: Call,
  method: "GET" | "POST" | "PUT",
  path: string,
  body: unknown,
  headers: Record<string, string>,
  f: Fetch,
  opts: { v1?: boolean; query?: Record<string, string>; write?: boolean } = {},
): Promise<unknown> {
  // 書き込み（広告の変更）は、承認した変更案の反映（apply.ts）からだけ。呼び先も変更用の許可リストで分ける
  const allowed = opts.write ? WRITE_PATHS.some((w) => w.method === method && w.path.test(path)) : method !== "PUT" && ALLOWED_PATHS.some((re) => re.test(path));
  if (!allowed) throw new AdsError("広告 API の呼び先の形がちがいます。", null);
  const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : "";
  let res: Response;
  try {
    res = await f(`${ADS_API}${path}${qs}`, {
      method,
      headers: {
        Authorization: `Bearer ${call.accessToken}`,
        // Ads API v1 は ClientId の見出しの名前が変わった（Amazon-Ads-ClientId）
        ...(opts.v1 ? { "Amazon-Ads-ClientId": call.clientId, "Content-Type": "application/json" } : { "Amazon-Advertising-API-ClientId": call.clientId }),
        ...(call.profileId ? { "Amazon-Advertising-API-Scope": call.profileId } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new AdsError("広告 API につながりませんでした。", null);
  }
  if (res.status === 401) throw new AdsError("広告 API が 401 を返しました（つなぎ直しが要ります）。", 401, true);
  if (res.status === 425) throw new AdsError("同じレポートをもう頼んでいます。", 425);
  if (res.status === 429) throw new AdsError("広告 API の回数の上限です。少し待ってからにします。", 429);
  if (!res.ok) {
    // 400 などは、Amazon の説明（どの値がだめか）を短く添える。鍵やトークンは入らない
    const detail = await res
      .json()
      .then((b: { detail?: unknown; message?: unknown; details?: unknown }) => [b?.detail, b?.message, b?.details].find((x) => typeof x === "string") as string | undefined)
      .catch(() => undefined);
    throw new AdsError(`広告 API が ${res.status} を返しました${detail ? `（${detail.slice(0, 150)}）` : ""}。`, res.status);
  }
  return res.json().catch(() => null);
}

export async function listAdsProfiles(call: Call, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(call, "GET", "/v2/profiles", undefined, {}, f);
}

/** キャンペーンの実績のレポートを頼む。返すのはレポートの ID */
export async function requestCampaignReport(call: Call, startDate: string, endDate: string, f: Fetch = fetch, product: AdProduct = "sp"): Promise<string> {
  return requestReport(call, campaignReportRequest(startDate, endDate, product), f);
}

/** レポートを頼む（中身は calc.ts・detail-report-calc.ts が作る）。レポートの ID を返す */
export async function requestReport(call: Call, body: unknown, f: Fetch = fetch): Promise<string> {
  const r = (await adsFetch(call, "POST", "/reporting/reports", body, {
    "Content-Type": "application/vnd.createasyncreportrequest.v3+json",
    Accept: "application/vnd.createasyncreportresponse.v3+json",
  }, f)) as { reportId?: unknown } | null;
  const id = typeof r?.reportId === "string" ? r.reportId : "";
  if (!/^[A-Za-z0-9-]{8,80}$/.test(id)) throw new AdsError("広告 API からレポートの ID がもらえませんでした。", null);
  return id;
}

export type ReportStatus = { status: "pending" } | { status: "done"; url: string } | { status: "failed"; reason: string };

export async function campaignReportStatus(call: Call, reportId: string, f: Fetch = fetch): Promise<ReportStatus> {
  const r = (await adsFetch(call, "GET", `/reporting/reports/${reportId}`, undefined, {}, f)) as { status?: unknown; url?: unknown; failureReason?: unknown } | null;
  if (r?.status === "COMPLETED" && typeof r.url === "string" && /^https:\/\//.test(r.url)) return { status: "done", url: r.url };
  if (r?.status === "FAILURE") return { status: "failed", reason: typeof r.failureReason === "string" ? r.failureReason.slice(0, 200) : "理由は不明" };
  return { status: "pending" };
}

/** できあがったレポートを取る（期限付きの URL。広告 API の鍵は付けない）。GZIP の JSON を開く */
export async function downloadReport(url: string, f: Fetch = fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await f(url, { cache: "no-store" });
  } catch {
    throw new AdsError("レポートを取れませんでした。", null);
  }
  if (!res.ok) throw new AdsError(`レポートの取得で ${res.status} が返りました。`, res.status);
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  try {
    return JSON.parse(text);
  } catch {
    throw new AdsError("レポートの形が JSON ではありませんでした。", null);
  }
}

/** Ads API v1 の query（SP・SB の中身を読む）。1ページぶんの返事 */
export async function queryV1(call: Call, resource: "campaigns" | "adGroups" | "ads" | "targets", body: Record<string, unknown>, f: Fetch = fetch): Promise<Record<string, unknown>> {
  const r = await adsFetch(call, "POST", `/adsApi/v1/query/${resource}`, body, {}, f, { v1: true });
  return r && typeof r === "object" ? (r as Record<string, unknown>) : {};
}

/** 従来の SD の一覧（配信中・一時停止）。1ページぶん */
export async function listSd(call: Call, resource: "campaigns" | "adGroups" | "productAds" | "targets", startIndex: number, count: number, f: Fetch = fetch): Promise<unknown[]> {
  const r = await adsFetch(call, "GET", `/sd/${resource}`, undefined, { Accept: "application/json" }, f, {
    query: { startIndex: String(startIndex), count: String(count), stateFilter: "enabled,paused" },
  });
  return Array.isArray(r) ? r : [];
}

/**
 * キャンペーンの予算・状態を変える（承認した変更案の反映だけが呼ぶ）。SP・SB は Ads API v1 の update、SD は従来の PUT。
 * 返事（成功・失敗の中身）をそのまま返す。読み方は proposal-calc.ts の updateResult
 */
export async function updateCampaign(call: Call, product: "sp" | "sb" | "sd", body: unknown, f: Fetch = fetch): Promise<unknown> {
  if (product === "sd") return adsFetch(call, "PUT", "/sd/campaigns", body, { "Content-Type": "application/json", Accept: "application/json" }, f, { write: true });
  return adsFetch(call, "POST", "/adsApi/v1/update/campaigns", body, {}, f, { v1: true, write: true });
}

/** キャンペーンを削除する（Amazon ではアーカイブ。代表が画面で決めたときだけ呼ぶ）。SP・SB は v1 の delete、SD は従来の PUT */
export async function archiveCampaign(call: Call, product: "sp" | "sb" | "sd", body: unknown, f: Fetch = fetch): Promise<unknown> {
  if (product === "sd") return adsFetch(call, "PUT", "/sd/campaigns", body, { "Content-Type": "application/json", Accept: "application/json" }, f, { write: true });
  return adsFetch(call, "POST", "/adsApi/v1/delete/campaigns", body, {}, f, { v1: true, write: true });
}

/** ターゲットの入札を変える（承認した変更案の反映だけが呼ぶ）。SP・SB は v1 の update、SD は従来の PUT */
export async function updateTargets(call: Call, product: "sp" | "sb" | "sd", body: unknown, f: Fetch = fetch): Promise<unknown> {
  if (product === "sd") return adsFetch(call, "PUT", "/sd/targets", body, { "Content-Type": "application/json", Accept: "application/json" }, f, { write: true });
  return adsFetch(call, "POST", "/adsApi/v1/update/targets", body, {}, f, { v1: true, write: true });
}

/** キーワード（または除外）を作る（承認した変更案の反映だけが呼ぶ）。SP・SB の v1 の create */
export async function createTargets(call: Call, body: unknown, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(call, "POST", "/adsApi/v1/create/targets", body, {}, f, { v1: true, write: true });
}

/** 新しいキャンペーン・広告グループ・広告を作る（承認した下書きの作成だけが呼ぶ）。SP・SB の v1 の create */
export async function createV1(call: Call, resource: "campaigns" | "adGroups" | "ads", body: unknown, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(call, "POST", `/adsApi/v1/create/${resource}`, body, {}, f, { v1: true, write: true });
}

/** SP のおすすめキーワード（ASIN から。読むだけ）。従来の SP の API（v5） */
export async function keywordRecommendations(call: Call, body: unknown, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(
    call,
    "POST",
    "/sp/targets/keywords/recommendations",
    body,
    { "Content-Type": "application/vnd.spkeywordsrecommendation.v5+json", Accept: "application/vnd.spkeywordsrecommendation.v5+json" },
    f,
  );
}

/** SP の商品ターゲティングのおすすめの商品（ASIN から。読むだけ）。従来の SP の API（v3） */
export async function productRecommendations(call: Call, body: unknown, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(
    call,
    "POST",
    "/sp/targets/products/recommendations",
    body,
    { "Content-Type": "application/vnd.spproductrecommendation.v3+json", Accept: "application/vnd.spproductrecommendationresponse.asins.v3+json" },
    f,
  );
}

/** SP の商品ターゲティングのおすすめのカテゴリ（ASIN から。読むだけ）。従来の SP の API（v3） */
export async function categoryRecommendations(call: Call, body: unknown, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(call, "POST", "/sp/targets/categories/recommendations", body, { "Content-Type": "application/vnd.spproducttargeting.v3+json", Accept: "application/json" }, f);
}

/** SD のキャンペーン・広告グループ・広告・ターゲットを作る（承認した下書きの作成だけが呼ぶ）。従来の SD の API */
export async function createSd(call: Call, resource: "campaigns" | "adGroups" | "productAds" | "targets", body: unknown, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(call, "POST", `/sd/${resource}`, body, { "Content-Type": "application/json", Accept: "application/json" }, f, { write: true });
}

/** 登録してあるブランドの一覧（SB のキャンペーンに使う。読むだけ）。従来の SB の API */
export async function listBrands(call: Call, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(call, "GET", "/brands", undefined, { Accept: "application/json" }, f);
}

/** クリエイティブアセット（動画・ロゴ）を探す（読むだけ。このシステムからは上げない） */
export async function searchAssets(call: Call, body: unknown, f: Fetch = fetch): Promise<unknown> {
  return adsFetch(
    call,
    "POST",
    "/assets/search",
    body,
    { "Content-Type": "application/json", Accept: "application/vnd.creativeassetssearchassetsresponse.v3+json" },
    f,
  );
}

/** キャンペーンの、今日の予算の使い具合（読むだけ。100件まで）。SP・SB・SD それぞれの窓口 */
export async function budgetUsage(call: Call, product: "sp" | "sb" | "sd", campaignIds: string[], f: Fetch = fetch): Promise<unknown> {
  const type = product === "sd" ? "application/json" : `application/vnd.${product}campaignbudgetusage.v1+json`;
  return adsFetch(call, "POST", `/${product}/campaigns/budget/usage`, { campaignIds: campaignIds.slice(0, 100) }, { "Content-Type": type, Accept: type }, f);
}

/** SP のキャンペーンの、今日の予算の使い具合（読むだけ。100件まで） */
export async function spBudgetUsage(call: Call, campaignIds: string[], f: Fetch = fetch): Promise<unknown> {
  return budgetUsage(call, "sp", campaignIds, f);
}
