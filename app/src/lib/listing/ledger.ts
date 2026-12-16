import "server-only";
import { query } from "@/lib/db";

// 出品台帳の読み出し（画面：/listing）。読むだけ。

export type LedgerSummary = {
  lastImport: { at: Date; by: string; fileName: string; notes: string[] } | null;
  series: {
    id: number;
    name: string;
    code: string;
    parentSku: string;
    parentLive: boolean;
    axes: string[];
    children: number;
    enabled: number;
    live: number;
    priced: number;
    linked: number;
  }[];
  categories: { key: string; name: string; partCategory: string; parts: { id: number; name: string; code: string; estCost: number | null; active: boolean; used: number; models: number }[] }[];
};

export async function getLedgerSummary(): Promise<LedgerSummary> {
  const [imports, series, cats, parts] = await Promise.all([
    query<{ imported_at: Date; name: string; file_name: string; notes: string[] }>(
      `SELECT i.imported_at, u.display_name AS name, i.file_name, i.notes FROM core.listing_imports i JOIN core.users u ON u.id = i.imported_by ORDER BY i.id DESC LIMIT 1`,
    ),
    query<LedgerSummary["series"][number]>(
      `SELECT s.id::int AS id, s.name, s.code, s.parent_sku AS "parentSku", s.parent_live AS "parentLive",
              coalesce((SELECT array_agg(a.name ORDER BY a.sort_order) FROM core.listing_axes a WHERE a.series_id = s.id), '{}') AS axes,
              (SELECT count(*)::int FROM core.listing_children c WHERE c.series_id = s.id) AS children,
              (SELECT count(*)::int FROM core.listing_children c WHERE c.series_id = s.id AND c.enabled) AS enabled,
              (SELECT count(*)::int FROM core.listing_children c WHERE c.series_id = s.id AND c.live) AS live,
              (SELECT count(*)::int FROM core.listing_children c WHERE c.series_id = s.id AND c.enabled AND c.price IS NOT NULL) AS priced,
              (SELECT count(*)::int FROM core.listing_children c WHERE c.series_id = s.id AND c.sku_id IS NOT NULL) AS linked
         FROM core.listing_series s ORDER BY s.sort_order, s.id`,
    ),
    query<{ key: string; name: string; part_category: string }>(`SELECT key, name, part_category FROM core.listing_categories ORDER BY sort_order, key`),
    query<{ id: number; category_key: string; name: string; code: string; est_cost: string | null; active: boolean; used: number; models: number }>(
      `SELECT p.id::int AS id, p.category_key, p.name, p.code, p.est_cost, p.active,
              ((SELECT count(*) FROM core.listing_child_parts x WHERE x.listing_part_id = p.id) + (SELECT count(*) FROM core.listing_series_fixed f WHERE f.listing_part_id = p.id))::int AS used,
              (SELECT count(*)::int FROM core.listing_part_models m WHERE m.listing_part_id = p.id) AS models
         FROM core.listing_parts p ORDER BY p.sort_order, p.id`,
    ),
  ]);
  const last = imports[0];
  return {
    lastImport: last ? { at: last.imported_at, by: last.name, fileName: last.file_name, notes: last.notes } : null,
    series,
    categories: cats.map((k) => ({
      key: k.key,
      name: k.name,
      partCategory: k.part_category,
      parts: parts
        .filter((p) => p.category_key === k.key)
        .map((p) => ({ id: p.id, name: p.name, code: p.code, estCost: p.est_cost === null ? null : Number(p.est_cost), active: p.active, used: p.used, models: p.models })),
    })),
  };
}

export type SeriesDetail = {
  id: number;
  name: string;
  code: string;
  parentSku: string;
  parentLive: boolean;
  productType: string;
  variationTheme: string;
  warranty: string;
  titleTpl: string;
  skuTpl: string;
  rules: number;
  axes: { id: number; name: string; category: string; columnField: string }[];
  fixed: { slotKey: string; category: string; part: string; qty: number; estCost: number | null }[];
  children: {
    id: number;
    sku: string;
    asin: string | null;
    live: boolean;
    enabled: boolean;
    price: number | null;
    linkedCode: string | null;
    parts: Record<number, { name: string; qty: number; estCost: number | null }>;
  }[];
};

export async function getSeriesDetail(id: number): Promise<SeriesDetail | null> {
  const [s] = await query<{
    id: number;
    name: string;
    code: string;
    parent_sku: string;
    parent_live: boolean;
    product_type: string;
    variation_theme: string;
    warranty: string;
    title_tpl: string;
    sku_tpl: string;
    rules: number;
  }>(
    `SELECT id::int AS id, name, code, parent_sku, parent_live, product_type, variation_theme, warranty, title_tpl, sku_tpl, jsonb_array_length(rules) AS rules
       FROM core.listing_series WHERE id = $1`,
    [id],
  );
  if (!s) return null;
  const [axes, fixed, children, cells] = await Promise.all([
    query<{ id: number; name: string; category: string; column_field: string }>(
      `SELECT a.id::int AS id, a.name, k.name AS category, a.column_field FROM core.listing_axes a JOIN core.listing_categories k ON k.key = a.category_key
        WHERE a.series_id = $1 ORDER BY a.sort_order, a.id`,
      [id],
    ),
    query<{ slot_key: string; category: string; part: string; qty: number; est_cost: string | null }>(
      `SELECT f.slot_key, k.name AS category, p.name AS part, f.qty, p.est_cost
         FROM core.listing_series_fixed f JOIN core.listing_parts p ON p.id = f.listing_part_id
         LEFT JOIN core.listing_categories k ON k.key = split_part(f.slot_key, '~', 1)
        WHERE f.series_id = $1 ORDER BY k.sort_order, f.slot_key`,
      [id],
    ),
    query<{ id: number; sku: string; asin: string | null; live: boolean; enabled: boolean; price: string | null; code: string | null }>(
      `SELECT c.id::int AS id, c.sku, c.asin, c.live, c.enabled, c.price, k.code
         FROM core.listing_children c LEFT JOIN core.skus k ON k.id = c.sku_id WHERE c.series_id = $1 ORDER BY c.sort_order, c.id`,
      [id],
    ),
    query<{ child_id: number; axis_id: number; name: string; qty: number; est_cost: string | null }>(
      `SELECT x.child_id::int AS child_id, x.axis_id::int AS axis_id, p.name, x.qty, p.est_cost
         FROM core.listing_child_parts x JOIN core.listing_parts p ON p.id = x.listing_part_id
         JOIN core.listing_children c ON c.id = x.child_id WHERE c.series_id = $1`,
      [id],
    ),
  ]);
  const byChild = new Map<number, SeriesDetail["children"][number]["parts"]>();
  for (const x of cells) {
    const m = byChild.get(x.child_id) ?? {};
    m[x.axis_id] = { name: x.name, qty: x.qty, estCost: x.est_cost === null ? null : Number(x.est_cost) };
    byChild.set(x.child_id, m);
  }
  return {
    id: s.id,
    name: s.name,
    code: s.code,
    parentSku: s.parent_sku,
    parentLive: s.parent_live,
    productType: s.product_type,
    variationTheme: s.variation_theme,
    warranty: s.warranty,
    titleTpl: s.title_tpl,
    skuTpl: s.sku_tpl,
    rules: s.rules,
    axes: axes.map((a) => ({ id: a.id, name: a.name, category: a.category, columnField: a.column_field })),
    fixed: fixed.map((f) => ({ slotKey: f.slot_key, category: f.category, part: f.part, qty: f.qty, estCost: f.est_cost === null ? null : Number(f.est_cost) })),
    children: children.map((c) => ({
      id: c.id,
      sku: c.sku,
      asin: c.asin,
      live: c.live,
      enabled: c.enabled,
      price: c.price === null ? null : Number(c.price),
      linkedCode: c.code,
      parts: byChild.get(c.id) ?? {},
    })),
  };
}
