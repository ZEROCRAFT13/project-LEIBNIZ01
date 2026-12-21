import "server-only";
import { addDays } from "@/lib/amazon-ads/calc";
import { splitCampaignRows, summarizeSeries, type SeriesRef, type SeriesSummary } from "@/lib/amazon-ads/series-calc";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";

// シリーズごとの広告の集計と TACoS（広告運用 追加設計書 5章）。読むだけ。
//   ・広告：日ごとに残した「広告した商品」「購入商品」の実績（SP。daily-reports.ts）と、SB・SD のキャンペーンの実績（広告している ASIN で等分）
//   ・全体の売上：Amazon の取引（SP-API の財務。売上・入金の画面と同じ元）の売上の行。入金に載った日で数える
//   ・シリーズ：出品台帳（F15）。台帳にない出品は機種ごと

export type SeriesView = { days: number; start: string; end: string; rows: SeriesSummary[]; unknownCost: number; hasData: boolean };

export async function seriesSummary(days: number, now: Date = new Date()): Promise<SeriesView> {
  const today = todayJst(now);
  const start = addDays(today, -days);
  const end = addDays(today, -1);
  const r = await loadSeries(start, end);
  return { days, start, end, rows: r.rows, unknownCost: r.unknownCost, hasData: r.hasData };
}

/** 期間（日本時間の日付、両端を含む）のシリーズごとの集計と、出品・ASIN → シリーズの対応 */
export async function loadSeries(start: string, end: string) {
  const [maps, ads, purchased, sbsd, totals] = await Promise.all([
    query<{ seller_sku: string | null; asin: string | null; key: string; name: string; in_ledger: boolean }>(
      `SELECT l.seller_sku, l.asin,
              coalesce('series:' || s.id, 'sku:' || k.id) AS key, coalesce(s.name, k.code || '（台帳にない機種）') AS name, s.id IS NOT NULL AS in_ledger
         FROM core.amazon_listings l JOIN core.skus k ON k.id = l.sku_id
         LEFT JOIN core.listing_children c ON c.sku_id = k.id
         LEFT JOIN core.listing_series s ON s.id = c.series_id
       UNION ALL
       SELECT nullif(c.sku, ''), c.asin, 'series:' || s.id, s.name, true
         FROM core.listing_children c JOIN core.listing_series s ON s.id = c.series_id`,
    ),
    query<{ seller_sku: string | null; asin: string | null; impressions: number; clicks: number; cost: number; sales: number; orders: number; same: number }>(
      `SELECT seller_sku, asin, sum(impressions)::int AS impressions, sum(clicks)::int AS clicks, sum(cost)::bigint AS cost,
              sum(sales)::bigint AS sales, sum(orders)::int AS orders, sum(same_sku_sales)::bigint AS same
         FROM core.ad_product_daily WHERE metric_date BETWEEN $1 AND $2 GROUP BY seller_sku, asin`,
      [start, end],
    ),
    query<{ advertised_sku: string | null; advertised_asin: string | null; purchased_asin: string; sales: number; orders: number }>(
      `SELECT advertised_sku, advertised_asin, purchased_asin, sum(sales)::bigint AS sales, sum(orders)::int AS orders
         FROM core.ad_purchased_daily WHERE metric_date BETWEEN $1 AND $2 GROUP BY advertised_sku, advertised_asin, purchased_asin`,
      [start, end],
    ),
    // SB・SD：キャンペーンの日ごとの実績と、広告している ASIN（追加設計書 5章）
    query<{ impressions: number; clicks: number; cost: number; sales: number; orders: number; asins: string[] | null }>(
      `SELECT sum(d.impressions)::int AS impressions, sum(d.clicks)::int AS clicks, sum(d.cost)::bigint AS cost, sum(d.sales)::bigint AS sales, sum(d.orders)::int AS orders,
              (SELECT array_agg(DISTINCT x) FROM core.ad_ads a, unnest(a.asins) x WHERE a.campaign_id = c.campaign_id AND a.state <> 'ARCHIVED') AS asins
         FROM core.ad_campaign_daily d JOIN core.ad_campaigns c ON c.campaign_id = d.campaign_id
        WHERE c.ad_product IN ('sb', 'sd') AND d.metric_date BETWEEN $1 AND $2
        GROUP BY c.campaign_id`,
      [start, end],
    ),
    query<{ seller_sku: string; sales: number }>(
      `SELECT t.seller_sku, sum(l.amount)::bigint AS sales
         FROM core.amazon_transactions t JOIN core.amazon_transaction_lines l ON l.transaction_id = t.id
        WHERE l.category = 'sales' AND t.seller_sku IS NOT NULL
          AND t.posted_at >= ($1::date)::timestamp AT TIME ZONE 'Asia/Tokyo' AND t.posted_at < (($2::date + 1))::timestamp AT TIME ZONE 'Asia/Tokyo'
        GROUP BY t.seller_sku`,
      [start, end],
    ),
  ]);
  const bySku = new Map<string, SeriesRef>();
  const byAsin = new Map<string, SeriesRef>();
  // 台帳のシリーズを優先する（同じ出品が台帳と機種の両方に出るとき）
  for (const m of [...maps].sort((a, b) => Number(a.in_ledger) - Number(b.in_ledger))) {
    const ref = { key: m.key, name: m.name, inLedger: m.in_ledger };
    if (m.seller_sku) bySku.set(m.seller_sku, ref);
    if (m.asin) byAsin.set(m.asin, ref);
  }
  const r = summarizeSeries(
    bySku,
    byAsin,
    [
      ...ads.map((a) => ({ sellerSku: a.seller_sku, asin: a.asin, impressions: a.impressions, clicks: a.clicks, cost: Number(a.cost), sales: Number(a.sales), orders: a.orders, sameSkuSales: Number(a.same) })),
      ...splitCampaignRows(sbsd.map((c) => ({ impressions: c.impressions, clicks: c.clicks, cost: Number(c.cost), sales: Number(c.sales), orders: c.orders, asins: c.asins ?? [] }))),
    ],
    purchased.map((p) => ({ advertisedSku: p.advertised_sku, advertisedAsin: p.advertised_asin, purchasedAsin: p.purchased_asin, sales: Number(p.sales), orders: p.orders })),
    totals.map((t) => ({ sellerSku: t.seller_sku, sales: Number(t.sales) })),
  );
  return { ...r, bySku, byAsin, hasData: ads.length > 0 || sbsd.length > 0 };
}
