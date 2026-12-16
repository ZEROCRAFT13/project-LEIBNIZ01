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

export type AdCampaignRow = AdTotals & { campaignId: string; adProduct: AdProduct; name: string; state: string | null; dailyBudget: number | null } & ReturnType<typeof adRatios>;

/** その月のキャンペーンごとの数字（広告費の多い順） */
export async function adCampaignsForMonth(month: string): Promise<AdCampaignRow[]> {
  const rows = await query<AdTotals & { campaignId: string; adProduct: AdProduct; name: string; state: string | null; dailyBudget: number | null }>(
    `SELECT c.campaign_id AS "campaignId", c.ad_product AS "adProduct", c.name, c.state, c.daily_budget AS "dailyBudget",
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

/** 最後の読み込みで、頼めなかった広告の種類（SB・SD を使っていないときなど）と理由 */
export async function adsUnavailable(): Promise<{ product: AdProduct; error: string }[]> {
  const [r] = await query<{ u: { product: AdProduct; error: string }[] | null }>(
    `SELECT summary->'unavailable' AS u FROM core.integration_runs WHERE kind = 'amazon_ads' AND ok ORDER BY id DESC LIMIT 1`,
  );
  return Array.isArray(r?.u) ? r.u : [];
}
