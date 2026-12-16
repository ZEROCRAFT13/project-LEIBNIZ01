// Amazon 広告 API の読み取りの決め方（DB・通信を使わない）。
//   ・極東（日本）の窓口だけを使う。読むのは SP・SB・SD のキャンペーンの実績（日ごと）
//   ・金額は円の整数にする（API の小数は四捨五入）。ACOS・ROAS はプログラムで計算する（ルール5）

import { brandAscii } from "@/lib/brand";

export const ADS_API = "https://advertising-api-fe.amazon.com";
export const ADS_AUTHORIZE_URL = "https://apac.account.amazon.com/ap/oa";
export const ADS_TOKEN_URL = "https://api.amazon.co.jp/auth/o2/token";
export const ADS_SCOPE = "advertising::campaign_management";
export const ADS_STATE_COOKIE = "zb_ads_state";

/** 広告の数字は、あとから（クリックから14日）増えるので、最近この日数ぶんを毎回読み直す */
export const ADS_LOOKBACK_DAYS = 14;

export type AdsConfig = { clientId: string; clientSecret: string; tokenKey: Buffer; appUrl: string };

export function adsConfigFromEnv(env: Record<string, string | undefined> = process.env): AdsConfig | null {
  const clientId = env.ADS_CLIENT_ID?.trim();
  const clientSecret = env.ADS_CLIENT_SECRET?.trim();
  const keyRaw = env.ADS_TOKEN_KEY?.trim();
  const appUrl = (env.APP_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
  if (!clientId || !clientSecret || !keyRaw) return null;
  const tokenKey = Buffer.from(keyRaw, "base64");
  if (tokenKey.length !== 32) return null;
  return { clientId, clientSecret, tokenKey, appUrl };
}

export function adsRedirectUri(config: Pick<AdsConfig, "appUrl">): string {
  return `${config.appUrl}/settings/amazon-ads/callback`;
}

export function adsAuthorizeUrl(config: AdsConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    scope: ADS_SCOPE,
    response_type: "code",
    redirect_uri: adsRedirectUri(config),
    state,
  });
  return `${ADS_AUTHORIZE_URL}?${params}`;
}

export type AdsProfile = { profileId: string; name: string; countryCode: string; type: string };

/** プロファイルの一覧から、日本のマーケットプレイスの出品者（seller）のものだけを取る */
export function jpSellerProfiles(body: unknown): AdsProfile[] {
  if (!Array.isArray(body)) return [];
  const out: AdsProfile[] = [];
  for (const p of body) {
    if (!p || typeof p !== "object") continue;
    const o = p as Record<string, unknown>;
    const info = (o.accountInfo ?? {}) as Record<string, unknown>;
    const id = typeof o.profileId === "number" || typeof o.profileId === "string" ? String(o.profileId) : "";
    if (!/^[0-9]{1,20}$/.test(id) || o.countryCode !== "JP" || info.type !== "seller") continue;
    out.push({ profileId: id, name: typeof info.name === "string" ? info.name.slice(0, 200) : "", countryCode: "JP", type: "seller" });
  }
  return out;
}

/** 広告の種類：スポンサープロダクト（SP）・スポンサーブランド（SB）・スポンサーディスプレイ（SD） */
export type AdProduct = "sp" | "sb" | "sd";
export const AD_PRODUCTS: AdProduct[] = ["sp", "sb", "sd"];
export const AD_PRODUCT_LABEL: Record<AdProduct, string> = { sp: "SP", sb: "SB", sd: "SD" };

/**
 * 種類ごとのキャンペーンのレポート（レポート v3）。広告経由の売上・注文・個数の列の名前が種類で違う：
 *   SP はクリックから14日（sales14d など）、SB・SD はその広告の決まりの期間（sales など）
 */
const REPORT_DEF: Record<AdProduct, { adProduct: string; reportTypeId: string; sales: string; purchases: string; units: string }> = {
  sp: { adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spCampaigns", sales: "sales14d", purchases: "purchases14d", units: "unitsSoldClicks14d" },
  sb: { adProduct: "SPONSORED_BRANDS", reportTypeId: "sbCampaigns", sales: "sales", purchases: "purchases", units: "unitsSold" },
  sd: { adProduct: "SPONSORED_DISPLAY", reportTypeId: "sdCampaigns", sales: "sales", purchases: "purchases", units: "unitsSold" },
};

/** キャンペーンの状態の出し方（SB・SD のレポートは小文字のことがある） */
export function campaignStateLabel(state: string | null): string {
  const s = state?.toUpperCase() ?? "";
  return s === "ENABLED" ? "配信中" : s === "PAUSED" ? "一時停止" : s === "ARCHIVED" ? "アーカイブ" : (state ?? "—");
}

export function reportColumns(product: AdProduct): string[] {
  const d = REPORT_DEF[product];
  return ["date", "campaignId", "campaignName", "campaignStatus", "campaignBudgetAmount", "impressions", "clicks", "cost", d.sales, d.purchases, d.units];
}

/** SP の列（前からの名前。テストで使う） */
export const REPORT_COLUMNS = reportColumns("sp");

/** キャンペーンの実績（日ごと）のレポートを頼む中身 */
export function campaignReportRequest(startDate: string, endDate: string, product: AdProduct = "sp") {
  const d = REPORT_DEF[product];
  return {
    name: `${brandAscii()} ${product.toUpperCase()} campaigns ${startDate}..${endDate}`,
    startDate,
    endDate,
    configuration: {
      adProduct: d.adProduct,
      groupBy: ["campaign"],
      columns: reportColumns(product),
      reportTypeId: d.reportTypeId,
      timeUnit: "DAILY",
      format: "GZIP_JSON",
    },
  };
}

export type CampaignDay = {
  date: string;
  campaignId: string;
  name: string;
  state: string | null;
  dailyBudget: number | null;
  impressions: number;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
  units: number;
};

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const yenInt = (v: unknown): number | null => {
  const n = num(v);
  return n === null ? null : Math.round(n);
};
const count = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Number.isInteger(n) ? n : null;
};

/** レポートの行を確かめて取り出す。形のおかしい行は数えて捨てる */
export function parseCampaignReport(body: unknown, product: AdProduct = "sp"): { rows: CampaignDay[]; skipped: number } {
  const d = REPORT_DEF[product];
  const list = Array.isArray(body) ? body : [];
  const rows: CampaignDay[] = [];
  let skipped = 0;
  for (const r of list) {
    const o = (r ?? {}) as Record<string, unknown>;
    const date = typeof o.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.date) ? o.date : null;
    const campaignId = typeof o.campaignId === "number" || typeof o.campaignId === "string" ? String(o.campaignId) : "";
    const name = typeof o.campaignName === "string" ? o.campaignName.trim().slice(0, 300) : "";
    const impressions = count(o.impressions);
    const clicks = count(o.clicks);
    const cost = yenInt(o.cost);
    const sales = yenInt(o[d.sales] ?? 0);
    const orders = count(o[d.purchases] ?? 0);
    const units = count(o[d.units] ?? 0);
    if (!date || !/^[0-9]{1,30}$/.test(campaignId) || !name || impressions === null || clicks === null || cost === null || sales === null || orders === null || units === null) {
      skipped += 1;
      continue;
    }
    rows.push({
      date,
      campaignId,
      name,
      state: typeof o.campaignStatus === "string" ? o.campaignStatus.slice(0, 30) : null,
      dailyBudget: yenInt(o.campaignBudgetAmount),
      impressions,
      clicks,
      cost,
      sales,
      orders,
      units,
    });
  }
  return { rows, skipped };
}

/** YYYY-MM-DD に日数を足す */
export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 読み直す範囲：きのうまでの ADS_LOOKBACK_DAYS 日 */
export function lookbackRange(today: string): { start: string; end: string } {
  const end = addDays(today, -1);
  return { start: addDays(end, -(ADS_LOOKBACK_DAYS - 1)), end };
}

export type AdTotals = { impressions: number; clicks: number; cost: number; sales: number; orders: number };

/** ACOS（広告費 ÷ 広告経由の売上 %）・ROAS（売上 ÷ 広告費）・CTR・CPC。分母が 0 なら null */
export function adRatios(t: AdTotals): { acosPct: number | null; roas: number | null; ctrPct: number | null; cpc: number | null } {
  return {
    acosPct: t.sales > 0 ? Math.round((t.cost * 1000) / t.sales) / 10 : null,
    roas: t.cost > 0 ? Math.round((t.sales * 100) / t.cost) / 100 : null,
    ctrPct: t.impressions > 0 ? Math.round((t.clicks * 10000) / t.impressions) / 100 : null,
    cpc: t.clicks > 0 ? Math.round(t.cost / t.clicks) : null,
  };
}

/**
 * 損益分岐の ACOS（%）。これより ACOS が高いと、広告で売るほど赤字。
 * 粗利（広告費の前）と売上は税抜、広告 API の「広告経由の売上」は税込（10%）として、税込の売上に合わせる：
 *   粗利 ÷（売上 × 1.1）
 */
export function breakevenAcosPct(grossBeforeAds: number, revenueExclTax: number): number | null {
  return revenueExclTax > 0 && grossBeforeAds > 0 ? Math.round((grossBeforeAds * 10000) / (revenueExclTax * 11)) / 10 : null;
}
