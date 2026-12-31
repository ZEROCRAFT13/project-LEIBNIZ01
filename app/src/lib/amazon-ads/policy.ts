import "server-only";
import { hasMainWord, isRole, viability, type SkuRole, type Viability } from "@/lib/amazon-ads/policy-calc";
import { conversionRate } from "@/lib/amazon-ads/judge-calc";
import { getMonthProfit } from "@/lib/gross-profit";
import { todayJst } from "@/lib/format";
import { query, withActor } from "@/lib/db";

// 広告の方針表（追加設計書 6章）。シリーズの TACoS の目標・決めた割合・オートの予算の割合と、機種の役割。決める・変えるのは代表だけ（DB でも止める）

export type SeriesPolicy = { seriesKey: string; tacosTargetPct: number | null; ratioPct: number | null; autoSharePct: number | null; updatedAt: Date };

export async function getSeriesPolicies(): Promise<Map<string, SeriesPolicy>> {
  const rows = await query<{ series_key: string; tacos: string | null; ratio: number | null; auto: number | null; updated_at: Date }>(
    `SELECT series_key, tacos_target_pct::text AS tacos, ratio_pct AS ratio, auto_share_pct AS auto, updated_at FROM core.ad_series_policies`,
  );
  return new Map(rows.map((r) => [r.series_key, { seriesKey: r.series_key, tacosTargetPct: r.tacos === null ? null : Number(r.tacos), ratioPct: r.ratio, autoSharePct: r.auto, updatedAt: r.updated_at }]));
}

/** 機種 → シリーズのキー（台帳のシリーズ、なければ機種） */
export async function seriesKeysOfSkus(): Promise<Map<number, string>> {
  const rows = await query<{ id: number; key: string }>(
    `SELECT k.id::int AS id, coalesce('series:' || c.series_id, 'sku:' || k.id) AS key FROM core.skus k LEFT JOIN core.listing_children c ON c.sku_id = k.id`,
  );
  return new Map(rows.map((r) => [r.id, r.key]));
}

/** シリーズごとの売れる在庫（FBA の販売可能＋自社出荷できる個体）。在庫を数えられないシリーズは入らない */
export async function sellableBySeries(): Promise<Map<string, number>> {
  const [keys, rows] = await Promise.all([
    seriesKeysOfSkus(),
    // 広告を在庫切れで止める決まりと同じ数え方：FBA の販売可能（最新）＋ 自社出荷できる出荷待ちの個体
    query<{ sku_id: number; fulfillable: number }>(
      `SELECT k.id::int AS sku_id,
              (coalesce((SELECT s.fulfillable FROM core.fba_inventory_snapshots s WHERE s.sku_id = k.id ORDER BY s.captured_at DESC LIMIT 1), 0)
               + (SELECT count(*) FROM core.units u
                   WHERE u.sku_id = k.id AND u.status = 'ready' AND k.amazon_fulfillment IN ('fbm', 'both')
                     AND NOT EXISTS (SELECT 1 FROM core.fba_shipment_units su JOIN core.fba_shipments f ON f.id = su.shipment_id
                                      WHERE su.unit_id = u.id AND f.status <> 'cancelled')
                     AND NOT EXISTS (SELECT 1 FROM core.order_units ou WHERE ou.unit_id = u.id AND ou.unlinked_at IS NULL)))::int AS fulfillable
         FROM core.skus k
        WHERE EXISTS (SELECT 1 FROM core.fba_inventory_snapshots s WHERE s.sku_id = k.id) OR k.amazon_fulfillment IN ('fbm', 'both')`,
    ),
  ]);
  const out = new Map<string, number>();
  for (const r of rows) {
    const k = keys.get(r.sku_id);
    if (k) out.set(k, (out.get(k) ?? 0) + r.fulfillable);
  }
  return out;
}

/** キャンペーン → シリーズ（広告している PC の機種の最初の1つ。関連性の仕分けと同じ決め方）。PC の機種がないキャンペーンは入らない */
export async function campaignSeriesKeys(): Promise<Map<string, string>> {
  const [rows, keys] = await Promise.all([
    query<{ campaign_id: string; sku_id: number }>(
      `SELECT a.campaign_id, min(k.id)::int AS sku_id
         FROM core.ad_ads a JOIN core.amazon_listings l ON l.asin = ANY(a.asins) JOIN core.skus k ON k.id = l.sku_id
        WHERE a.state <> 'ARCHIVED' AND k.kind = 'pc' GROUP BY a.campaign_id`,
    ),
    seriesKeysOfSkus(),
  ]);
  const out = new Map<string, string>();
  for (const r of rows) {
    const k = keys.get(r.sku_id);
    if (k) out.set(r.campaign_id, k);
  }
  return out;
}

export async function setSeriesPolicy(
  userId: number,
  seriesKey: string,
  v: { tacosTargetPct: number | null; ratioPct: number | null; autoSharePct: number | null },
): Promise<{ ok: boolean; message: string }> {
  if (!/^(series|sku):[0-9]{1,18}$/.test(seriesKey)) return { ok: false, message: "シリーズが分かりません。" };
  await withActor({ kind: "user", userId }, (c) =>
    c.query(
      `INSERT INTO core.ad_series_policies (series_key, tacos_target_pct, ratio_pct, auto_share_pct, updated_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (series_key) DO UPDATE SET tacos_target_pct = $2, ratio_pct = $3, auto_share_pct = $4, updated_by = $5, updated_at = now()`,
      [seriesKey, v.tacosTargetPct, v.ratioPct, v.autoSharePct, userId],
    ),
  );
  return { ok: true, message: "方針を保存しました。次に案を作るときから使います。" };
}

export type SkuRoleRow = { skuId: number; code: string; name: string; seriesKey: string; role: SkuRole; note: string; kind: "pc" | "parts" };

export async function listSkuRoles(): Promise<SkuRoleRow[]> {
  return query<SkuRoleRow>(
    `SELECT k.id::int AS "skuId", k.code, k.name, coalesce('series:' || c.series_id, 'sku:' || k.id) AS "seriesKey",
            coalesce(r.role, 'normal') AS role, coalesce(r.note, '') AS note, k.kind
       FROM core.skus k
       LEFT JOIN core.listing_children c ON c.sku_id = k.id
       LEFT JOIN core.ad_sku_roles r ON r.sku_id = k.id
      WHERE k.active AND EXISTS (SELECT 1 FROM core.amazon_listings l WHERE l.sku_id = k.id AND l.active)
      ORDER BY k.code`,
  );
}

export async function setSkuRole(userId: number, skuId: number, role: unknown, note: string): Promise<{ ok: boolean; message: string }> {
  if (!isRole(role) || !Number.isInteger(skuId)) return { ok: false, message: "役割が分かりません。" };
  await withActor({ kind: "user", userId }, (c) =>
    c.query(
      `INSERT INTO core.ad_sku_roles (sku_id, role, note, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (sku_id) DO UPDATE SET role = $2, note = $3, updated_by = $4, updated_at = now()`,
      [skuId, role, note.slice(0, 200), userId],
    ),
  );
  return { ok: true, message: "役割を保存しました。" };
}

/** 「ふつう」の機種だけを「主力」にする（メモは残す）。「スペック指名だけ」「広告しない」は代表が決めたものなので変えない */
async function markSkusMain(userId: number, skuIds: number[]): Promise<number> {
  if (skuIds.length === 0) return 0;
  return withActor({ kind: "user", userId }, async (c) => {
    const r = await c.query(
      `INSERT INTO core.ad_sku_roles (sku_id, role, updated_by) SELECT k.id, 'main', $2 FROM core.skus k WHERE k.id = ANY($1::bigint[])
       ON CONFLICT (sku_id) DO UPDATE SET role = 'main', updated_by = $2, updated_at = now() WHERE core.ad_sku_roles.role = 'normal'`,
      [skuIds, userId],
    );
    return r.rowCount ?? 0;
  });
}

/** 新しい広告で選んだ出品の機種を「主力」にする */
export async function markListingsMain(userId: number, listingIds: number[]): Promise<number> {
  const rows = await query<{ id: number }>(`SELECT DISTINCT sku_id::int AS id FROM core.amazon_listings WHERE id = ANY($1::bigint[]) AND active`, [listingIds]);
  return markSkusMain(userId, rows.map((r) => r.id));
}

export type MainCampaign = { campaignId: string; name: string; skuIds: number[] };

/** 名前に「主力」が入ったキャンペーンと、そこで広告している「ふつう」の機種（画面で、まとめて「主力」にする） */
export async function listMainCampaigns(): Promise<MainCampaign[]> {
  // 広告の写し（ad_ads）は次の読み込みまで入らないので、この画面で作ったものは下書きの出品からも見る
  const rows = await query<{ campaignId: string; name: string; skuIds: number[] }>(
    `SELECT c.campaign_id AS "campaignId", c.name, array_agg(DISTINCT x.sku_id::int) AS "skuIds"
       FROM core.ad_campaigns c
       JOIN (SELECT a.campaign_id, l.sku_id FROM core.ad_ads a
               JOIN core.amazon_listings l ON l.seller_sku = ANY(a.seller_skus) OR (cardinality(a.seller_skus) = 0 AND l.asin = ANY(a.asins))
              WHERE a.state <> 'ARCHIVED' AND l.active
             UNION
             SELECT d.campaign_id, l.sku_id FROM core.ad_campaign_drafts d
               JOIN core.ad_draft_listings dl ON dl.draft_id = d.id JOIN core.amazon_listings l ON l.id = dl.listing_id
              WHERE l.active AND NOT EXISTS (SELECT 1 FROM core.ad_ads a WHERE a.campaign_id = d.campaign_id)) x ON x.campaign_id = c.campaign_id
       LEFT JOIN core.ad_sku_roles r ON r.sku_id = x.sku_id
      WHERE upper(coalesce(c.state, '')) <> 'ARCHIVED' AND coalesce(r.role, 'normal') = 'normal'
      GROUP BY c.campaign_id, c.name ORDER BY c.name`,
  );
  return rows.filter((r) => hasMainWord(r.name));
}

export async function markCampaignMain(userId: number, campaignId: string): Promise<{ ok: boolean; message: string }> {
  const target = (await listMainCampaigns()).find((c) => c.campaignId === campaignId);
  if (!target) return { ok: false, message: "主力にする機種がありません。画面を読み直してください。" };
  const n = await markSkusMain(userId, target.skuIds);
  return { ok: true, message: `${n}機種を「主力」にしました。` };
}

/**
 * 小物（部品の出品）の機種ごとに、広告が成り立つか（追加設計書 14章）。
 * 1個の粗利：今月と先月の管理会計の粗利 ÷ 数。成約率：直近90日の広告した商品の実績（注文5件以上）、なければ小物全体
 */
export async function partsViability(ratioPct: number, now: Date = new Date()): Promise<Map<number, Viability>> {
  const today = todayJst(now);
  const thisMonth = today.slice(0, 7);
  const prev = new Date(Date.parse(`${thisMonth}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 7);
  const gross = new Map<number, { gross: number; units: number }>();
  for (const m of [prev, thisMonth]) {
    const p = await getMonthProfit(m);
    for (const r of p?.rows ?? []) {
      if (r.skuId === null || r.row.gross === null || r.kind !== "parts") continue;
      const g = gross.get(r.skuId) ?? { gross: 0, units: 0 };
      g.gross += r.row.gross;
      g.units += r.row.units;
      gross.set(r.skuId, g);
    }
  }
  const ads = await query<{ sku_id: number; clicks: number; orders: number }>(
    `SELECT l.sku_id::int AS sku_id, sum(a.clicks)::int AS clicks, sum(a.orders)::int AS orders
       FROM core.ad_product_daily a JOIN core.amazon_listings l ON l.seller_sku = a.seller_sku JOIN core.skus k ON k.id = l.sku_id
      WHERE k.kind = 'parts' AND a.metric_date >= $1::date - 90 GROUP BY l.sku_id`,
    [today],
  );
  const all = ads.reduce((a, r) => ({ clicks: a.clicks + r.clicks, orders: a.orders + r.orders }), { clicks: 0, orders: 0 });
  const groupCvr = conversionRate(all);
  const out = new Map<number, Viability>();
  for (const [skuId, g] of gross) {
    if (g.units <= 0) continue;
    const own = ads.find((a) => a.sku_id === skuId);
    const cvr = (own ? conversionRate(own) : null) ?? groupCvr;
    if (cvr === null) continue;
    const v = viability(g.gross / g.units, cvr, ratioPct, !(own && conversionRate(own) !== null));
    if (v) out.set(skuId, v);
  }
  return out;
}
