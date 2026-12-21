import "server-only";
import { isRole, type SkuRole } from "@/lib/amazon-ads/policy-calc";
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

export type SkuRoleRow = { skuId: number; code: string; name: string; seriesKey: string; role: SkuRole; note: string };

export async function listSkuRoles(): Promise<SkuRoleRow[]> {
  return query<SkuRoleRow>(
    `SELECT k.id::int AS "skuId", k.code, k.name, coalesce('series:' || c.series_id, 'sku:' || k.id) AS "seriesKey",
            coalesce(r.role, 'normal') AS role, coalesce(r.note, '') AS note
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
