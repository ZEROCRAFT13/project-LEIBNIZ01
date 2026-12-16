import "server-only";
import { adRatios, type AdProduct, type AdTotals } from "@/lib/amazon-ads/calc";
import { query } from "@/lib/db";

// 売上サマリー（F14）に出す広告の数字。足し算は DB、割合はプログラム（adRatios）で出す。

export type AdMonth = AdTotals & { month: string; units: number };

/** 月ごとの広告の合計（広告 API の実績。月は日本の日付） */
export async function adMonths(months: string[]): Promise<AdMonth[]> {
  if (months.length === 0) return [];
  const rows = await query<AdMonth>(
    `SELECT to_char(metric_date, 'YYYY-MM') AS month, sum(impressions)::int AS impressions, sum(clicks)::int AS clicks,
            sum(cost)::bigint AS cost, sum(sales)::bigint AS sales, sum(orders)::int AS orders, sum(units)::int AS units
       FROM core.ad_campaign_daily WHERE to_char(metric_date, 'YYYY-MM') = ANY($1::text[])
      GROUP BY 1`,
    [months],
  );
  return months.map((m) => rows.find((r) => r.month === m) ?? { month: m, impressions: 0, clicks: 0, cost: 0, sales: 0, orders: 0, units: 0 });
}

export type AdCampaignRow = AdTotals & {
  campaignId: string;
  adProduct: AdProduct;
  name: string;
  state: string | null;
  dailyBudget: number | null;
  targeting: "auto" | "manual" | null;
  /** 広告している ASIN から分かった機種（出品の登録から） */
  skus: string[];
} & ReturnType<typeof adRatios>;

/** その月のキャンペーンごとの数字（広告費の多い順） */
export async function adCampaignsForMonth(month: string): Promise<AdCampaignRow[]> {
  const rows = await query<AdTotals & { campaignId: string; adProduct: AdProduct; name: string; state: string | null; dailyBudget: number | null; targeting: "auto" | "manual" | null; skus: string[] }>(
    `SELECT c.campaign_id AS "campaignId", c.ad_product AS "adProduct", c.name, c.state, c.daily_budget AS "dailyBudget", c.targeting,
            coalesce((SELECT array_agg(DISTINCT s.code ORDER BY s.code)
                        FROM core.ad_ads a JOIN core.amazon_listings l ON l.asin = ANY(a.asins) JOIN core.skus s ON s.id = l.sku_id
                       WHERE a.campaign_id = c.campaign_id AND a.state <> 'ARCHIVED'), '{}') AS skus,
            sum(d.impressions)::int AS impressions, sum(d.clicks)::int AS clicks, sum(d.cost)::bigint AS cost,
            sum(d.sales)::bigint AS sales, sum(d.orders)::int AS orders
       FROM core.ad_campaign_daily d JOIN core.ad_campaigns c ON c.campaign_id = d.campaign_id
      WHERE to_char(d.metric_date, 'YYYY-MM') = $1
      GROUP BY c.campaign_id ORDER BY sum(d.cost) DESC, c.name`,
    [month],
  );
  return rows.map((r) => ({ ...r, ...adRatios(r) }));
}

/** 広告の数字がいつの分まであるか */
export async function adLatestDate(): Promise<string | null> {
  const [r] = await query<{ d: string | null }>(`SELECT max(metric_date)::text AS d FROM core.ad_campaign_daily`);
  return r?.d ?? null;
}

/** 最後の読み込みで読めなかったもの：実績のレポート（種類ごと）と、広告の中身（種類ごと、または全体のエラー） */
export async function adsUnavailable(): Promise<{ product: AdProduct | null; what: "実績" | "中身" | "キーワードの実績" | "検索語句の実績"; error: string }[]> {
  const [rep] = await query<{ u: { product: AdProduct; error: string }[] | null; d: { product: AdProduct; kind: string; error: string }[] | null }>(
    `SELECT summary->'unavailable' AS u, summary->'details'->'unavailable' AS d FROM core.integration_runs WHERE kind = 'amazon_ads' AND ok ORDER BY id DESC LIMIT 1`,
  );
  const [st] = await query<{ s: { unavailable?: { product: AdProduct; error: string }[]; error?: string } | null }>(
    `SELECT summary->'structure' AS s FROM core.integration_runs WHERE kind = 'amazon_ads' AND ok AND summary ? 'structure' ORDER BY id DESC LIMIT 1`,
  );
  const out: { product: AdProduct | null; what: "実績" | "中身" | "キーワードの実績" | "検索語句の実績"; error: string }[] = [];
  for (const u of Array.isArray(rep?.u) ? rep.u : []) out.push({ product: u.product, what: "実績", error: u.error });
  for (const u of Array.isArray(rep?.d) ? rep.d : [])
    out.push({ product: u.product, what: u.kind === "search_terms" ? "検索語句の実績" : "キーワードの実績", error: u.error });
  if (typeof st?.s?.error === "string") out.push({ product: null, what: "中身", error: st.s.error });
  for (const u of Array.isArray(st?.s?.unavailable) ? st.s.unavailable : []) out.push({ product: u.product, what: "中身", error: u.error });
  return out;
}

export type SearchTermRow = {
  adProduct: AdProduct;
  campaignName: string | null;
  targetText: string;
  matchType: string | null;
  searchTerm: string;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
  acosPct: number | null;
};

/** 検索語句ごとの実績（直近に読んだ14日ぶん）。広告費の多い順 */
export async function topSearchTerms(limit = 30): Promise<{ periodStart: string | null; periodEnd: string | null; rows: SearchTermRow[] }> {
  const rows = await query<SearchTermRow & { periodStart: string; periodEnd: string }>(
    `SELECT t.ad_product AS "adProduct", c.name AS "campaignName", t.target_text AS "targetText", t.match_type AS "matchType", t.search_term AS "searchTerm",
            t.clicks, t.cost::int AS cost, t.sales::int AS sales, t.orders,
            CASE WHEN t.sales > 0 THEN round(t.cost * 100.0 / t.sales, 1)::float8 END AS "acosPct",
            t.period_start::text AS "periodStart", t.period_end::text AS "periodEnd"
       FROM core.ad_search_term_stats t LEFT JOIN core.ad_campaigns c ON c.campaign_id = t.campaign_id
      ORDER BY t.cost DESC, t.search_term LIMIT $1`,
    [limit],
  );
  return { periodStart: rows[0]?.periodStart ?? null, periodEnd: rows[0]?.periodEnd ?? null, rows };
}
