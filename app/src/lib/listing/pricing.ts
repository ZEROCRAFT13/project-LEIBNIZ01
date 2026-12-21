import "server-only";
import { query, withActor } from "@/lib/db";
import { resolveComposition, slotDefName, type CompCategory, type CompPart, type CompSeries } from "@/lib/listing/composition-calc";
import type { LedgerRule } from "@/lib/listing/ledger-import-calc";
import {
  childCost,
  evalPrice,
  invertIssues,
  marginOptions,
  MARGIN_STEPS,
  priceIssues,
  suggestPrice,
  type CostLine,
  type MarginOption,
  type PriceEval,
  type PriceIssue,
  type PricingSettings,
} from "@/lib/listing/pricing-calc";

// 出品台帳の見込み原価と売価（画面：/listing/series/[id]、/listing/settings）。計算は pricing-calc.ts。

export async function getPricingSettings(): Promise<PricingSettings> {
  const [s] = await query<{
    tax_mode: "ex" | "in";
    cost_in: "ex" | "in";
    tax_rate: string;
    fee_rate: string;
    fee_tax: boolean;
    target_margin: string;
    min_margin: string;
    round_unit: number;
    round_ending: number;
    jump_pct: string;
    cost_lines: { name: string; type: "fixed" | "pct"; value: number; notax: boolean }[];
  }>(`SELECT tax_mode, cost_in, tax_rate, fee_rate, fee_tax, target_margin, min_margin, round_unit, round_ending, jump_pct, cost_lines FROM core.listing_settings WHERE id = 1`);
  return {
    taxMode: s.tax_mode,
    costIn: s.cost_in,
    taxRate: Number(s.tax_rate),
    feeRate: Number(s.fee_rate),
    feeTax: s.fee_tax,
    targetMargin: Number(s.target_margin),
    minMargin: Number(s.min_margin),
    roundUnit: s.round_unit,
    roundEnding: s.round_ending,
    jumpPct: Number(s.jump_pct),
    costLines: (s.cost_lines ?? []).map((l) => ({ name: String(l.name ?? ""), type: l.type === "pct" ? "pct" : "fixed", value: Number(l.value) || 0, notax: l.notax === true })),
  };
}

export type PricedChild = {
  id: number;
  sku: string;
  asin: string | null;
  live: boolean;
  enabled: boolean;
  linkedCode: string | null;
  /** 項目 id → 部品 */
  parts: Record<number, { name: string; qty: number }>;
  base: number;
  lines: CostLine[];
  missing: string[];
  price: number | null;
  prev: number | null;
  ev: PriceEval;
  suggested: number | null;
  /** この構成だけの原価の調整（円） */
  adj: number;
  /** 利益率ごとの売価（5%刻み） */
  options: MarginOption[];
  issues: PriceIssue[];
  excluded: boolean;
};

export async function getSeriesPricing(seriesId: number): Promise<{ settings: PricingSettings; axes: { id: number; name: string }[]; children: PricedChild[] } | null> {
  const [s] = await query<{ id: number; name: string; rules: LedgerRule[]; extra_cost: string }>(
    `SELECT id::int AS id, name, rules, extra_cost FROM core.listing_series WHERE id = $1`,
    [seriesId],
  );
  if (!s) return null;
  const [settings, cats, parts, axes, fixed, children, sel] = await Promise.all([
    getPricingSettings(),
    query<{ key: string; name: string; part_category: string; max_qty: number; slots: number }>(`SELECT key, name, part_category, max_qty, slots FROM core.listing_categories ORDER BY sort_order, key`),
    query<{ id: number; key: string; name: string; category_key: string; est_cost: string | null }>(`SELECT id::int AS id, key, name, category_key, est_cost FROM core.listing_parts`),
    query<{ id: number; key: string; name: string; category_key: string }>(
      `SELECT id::int AS id, key, name, category_key FROM core.listing_axes WHERE series_id = $1 ORDER BY sort_order, id`,
      [seriesId],
    ),
    query<{ slot_key: string; part_id: number; qty: number }>(`SELECT slot_key, listing_part_id::int AS part_id, qty FROM core.listing_series_fixed WHERE series_id = $1`, [seriesId]),
    query<{
      id: number;
      sku: string;
      asin: string | null;
      live: boolean;
      enabled: boolean;
      price: string | null;
      amazon_price: string | null;
      adj: string;
      ack_loss: string | null;
      ack_jump: string | null;
      last: { price?: number | null } | null;
      overrides: { fx?: Record<string, string>; fq?: Record<string, number> };
      code: string | null;
    }>(
      `SELECT c.id::int AS id, c.sku, c.asin, c.live, c.enabled, c.price, c.amazon_price, c.adj, c.ack_loss, c.ack_jump, c.last, c.overrides, k.code
         FROM core.listing_children c LEFT JOIN core.skus k ON k.id = c.sku_id WHERE c.series_id = $1 ORDER BY c.sort_order, c.id`,
      [seriesId],
    ),
    query<{ child_id: number; axis_id: number; part_id: number; qty: number }>(
      `SELECT x.child_id::int AS child_id, x.axis_id::int AS axis_id, x.listing_part_id::int AS part_id, x.qty
         FROM core.listing_child_parts x JOIN core.listing_children c ON c.id = x.child_id WHERE c.series_id = $1`,
      [seriesId],
    ),
  ]);
  const categories: CompCategory[] = cats.map((c) => ({ key: c.key, name: c.name, partCategory: c.part_category, maxQty: c.max_qty, slots: c.slots }));
  const partMap = new Map<number, CompPart & { estCost: number | null }>(
    parts.map((p) => [p.id, { id: p.id, key: p.key, name: p.name, categoryKey: p.category_key, estCost: p.est_cost === null ? null : Number(p.est_cost) }]),
  );
  const comp: CompSeries = {
    name: s.name,
    axes: axes.map((a) => ({ id: a.id, key: a.key, name: a.name, categoryKey: a.category_key })),
    fixed: fixed.map((f) => ({ slotKey: f.slot_key, partId: f.part_id, qty: f.qty })),
    rules: s.rules,
  };
  const axisName = new Map(axes.map((a) => [`axis:${a.key}`, a.name]));
  const selBy = new Map<number, { axisId: number; partId: number; qty: number }[]>();
  for (const x of sel) selBy.set(x.child_id, [...(selBy.get(x.child_id) ?? []), { axisId: x.axis_id, partId: x.part_id, qty: x.qty }]);
  const seriesExtra = Number(s.extra_cost);
  const rows: PricedChild[] = children.map((c) => {
    const r = resolveComposition(categories, partMap, comp, { sel: selBy.get(c.id) ?? [], overrides: c.overrides ?? {} });
    const slots = r.slots.map((x) => {
      const p = partMap.get(x.partId)!;
      return { label: axisName.get(x.slotKey) ?? slotDefName(categories, x.slotKey), name: p.name, qty: x.qty, estCost: p.estCost };
    });
    const extras = [...r.extras];
    if (seriesExtra) extras.push({ label: "シリーズの加算", amount: seriesExtra });
    if (Number(c.adj)) extras.push({ label: "この構成の調整", amount: Number(c.adj) });
    const cost = childCost(slots, extras);
    const price = c.price === null ? null : Number(c.price);
    const prev = c.last?.price != null ? Number(c.last.price) : c.amazon_price !== null ? Number(c.amazon_price) : null;
    const ev = evalPrice(settings, cost.base, price);
    const parts: PricedChild["parts"] = {};
    for (const x of selBy.get(c.id) ?? []) parts[x.axisId] = { name: partMap.get(x.partId)?.name ?? "?", qty: x.qty };
    return {
      id: c.id,
      sku: c.sku,
      asin: c.asin,
      live: c.live,
      enabled: c.enabled,
      linkedCode: c.code,
      parts,
      base: cost.base,
      lines: cost.lines,
      missing: cost.missing,
      price,
      prev,
      ev,
      suggested: cost.missing.length === 0 ? suggestPrice(settings, cost.base) : null,
      adj: Number(c.adj),
      // 単価がそろっていない構成は、利益率から売価を出せない
      options: cost.missing.length === 0 ? marginOptions(settings, cost.base) : marginOptions(settings, cost.base).map((o) => ({ ...o, price: null, profit: null })),
      issues: c.enabled ? priceIssues(settings, { missing: cost.missing, price, ev, prev, ackLoss: c.ack_loss === null ? null : Number(c.ack_loss), ackJump: c.ack_jump === null ? null : Number(c.ack_jump) }) : [],
      excluded: r.excluded,
    };
  });
  const inv = invertIssues(
    axes.map((a) => ({ id: a.id, name: a.name })),
    rows.filter((r) => r.enabled).map((r) => ({ key: String(r.id), sel: Object.fromEntries((selBy.get(r.id) ?? []).map((x) => [x.axisId, x.partId])), base: r.base, price: r.price, sku: r.sku })),
  );
  for (const r of rows) r.issues.push(...(inv.get(String(r.id)) ?? []));
  return { settings, axes: axes.map((a) => ({ id: a.id, name: a.name })), children: rows };
}

const MAX_PRICE = 99_999_999;

/** 売価を決める（税込・円の整数。空なら未設定に戻す） */
export async function setChildPrice(userId: number, childId: number, price: number | null): Promise<{ ok: boolean; message: string }> {
  if (price !== null && (!Number.isSafeInteger(price) || price <= 0 || price > MAX_PRICE)) return { ok: false, message: "売価は1円以上の整数で入れてください。" };
  const n = await withActor({ kind: "user", userId }, async (c) => (await c.query(`UPDATE core.listing_children SET price = $2 WHERE id = $1`, [childId, price])).rowCount);
  return n === 1 ? { ok: true, message: price === null ? "売価を空にしました。" : `売価を ${price.toLocaleString("ja-JP")}円にしました。` } : { ok: false, message: "その構成はありません。" };
}

/** 赤字・急な値動きを確認した（いまの売価で） */
export async function ackChildPrice(userId: number, childId: number, kind: "loss" | "jump"): Promise<{ ok: boolean; message: string }> {
  const col = kind === "loss" ? "ack_loss" : "ack_jump";
  const n = await withActor({ kind: "user", userId }, async (c) => (await c.query(`UPDATE core.listing_children SET ${col} = price WHERE id = $1 AND price IS NOT NULL`, [childId])).rowCount);
  return n === 1 ? { ok: true, message: kind === "loss" ? "赤字を確認しました。" : "値動きを確認しました。" } : { ok: false, message: "売価のない構成は確認できません。" };
}

/** 出品する構成のうち、売価が空で単価がそろっているものに提案の売価を入れる */
export async function fillSuggestedPrices(userId: number, seriesId: number): Promise<{ ok: boolean; message: string }> {
  const p = await getSeriesPricing(seriesId);
  if (!p) return { ok: false, message: "そのシリーズはありません。" };
  const todo = p.children.filter((c) => c.enabled && c.price === null && c.suggested !== null && !c.excluded);
  if (todo.length === 0) return { ok: false, message: "提案の売価を入れられる構成はありません（売価が空で、見込みの仕入単価がそろっているもの）。" };
  await withActor({ kind: "user", userId }, async (c) => {
    for (const r of todo) await c.query(`UPDATE core.listing_children SET price = $2 WHERE id = $1 AND price IS NULL`, [r.id, r.suggested]);
  });
  return { ok: true, message: `${todo.length} 件に提案の売価を入れました。` };
}

/** 見込みの仕入単価を直す（円の整数。空なら未入力） */
export async function setPartEstCost(userId: number, partId: number, cost: number | null): Promise<{ ok: boolean; message: string }> {
  if (cost !== null && (!Number.isSafeInteger(cost) || cost < 0 || cost > MAX_PRICE)) return { ok: false, message: "見込みの仕入単価は0円以上の整数で入れてください。" };
  const n = await withActor({ kind: "user", userId }, async (c) => (await c.query(`UPDATE core.listing_parts SET est_cost = $2 WHERE id = $1`, [partId, cost])).rowCount);
  return n === 1 ? { ok: true, message: "見込みの仕入単価を保存しました。" } : { ok: false, message: "その部品はありません。" };
}

/** 売価の設定を保存する（値は parseSettingsInput で確かめたもの） */
export async function savePricingSettings(userId: number, s: PricingSettings): Promise<void> {
  await withActor({ kind: "user", userId }, async (c) => {
    await c.query(
      `UPDATE core.listing_settings SET tax_mode = $1, cost_in = $2, tax_rate = $3, fee_rate = $4, fee_tax = $5, target_margin = $6, min_margin = $7,
         round_unit = $8, round_ending = $9, jump_pct = $10, cost_lines = $11 WHERE id = 1`,
      [s.taxMode, s.costIn, s.taxRate, s.feeRate, s.feeTax, s.targetMargin, s.minMargin, s.roundUnit, s.roundEnding, s.jumpPct, JSON.stringify(s.costLines.map((l, i) => ({ key: `l${i + 1}`, ...l })))],
    );
  });
}

/**
 * 利益率を選んで、売価をまとめて入れ直す（前の出品台帳の「利益・利益率」のプルダウン）。
 * 対象は出品する・組み合わせ不可でない構成（childIds があればその中だけ）。元に戻せるように、変える前の売価を返す
 */
export async function setPricesByMargin(
  userId: number,
  seriesId: number,
  pct: number,
  childIds: number[] | null,
): Promise<{ ok: boolean; message: string; before?: { id: number; price: number | null }[] }> {
  if (!(MARGIN_STEPS as readonly number[]).includes(pct)) return { ok: false, message: "利益率は 5〜30% の5%刻みから選んでください。" };
  const p = await getSeriesPricing(seriesId);
  if (!p) return { ok: false, message: "そのシリーズはありません。" };
  const targets = p.children.filter((c) => c.enabled && !c.excluded && (childIds === null || childIds.includes(c.id)));
  const changes = targets
    .map((c) => ({ c, price: c.options.find((o) => o.pct === pct)?.price ?? null }))
    .filter((x): x is { c: PricedChild; price: number } => x.price !== null && x.price !== x.c.price);
  if (changes.length === 0) return { ok: false, message: targets.length === 0 ? "対象の構成がありません（出品しないもの・組み合わせ不可は対象外）。" : `すべて、すでに利益率 ${pct}% の売価です。` };
  await withActor({ kind: "user", userId }, async (c) => {
    for (const x of changes) await c.query(`UPDATE core.listing_children SET price = $2 WHERE id = $1 AND series_id = $3`, [x.c.id, x.price, seriesId]);
  });
  return { ok: true, message: `${changes.length} 件の売価を、利益率 ${pct}% になる額に変えました。`, before: changes.map((x) => ({ id: x.c.id, price: x.c.price })) };
}

/** まとめて変えた売価を元に戻す（同じシリーズの構成だけ） */
export async function restorePrices(userId: number, seriesId: number, before: unknown): Promise<{ ok: boolean; message: string }> {
  const list = Array.isArray(before) ? before : [];
  const rows = list
    .map((b) => b as { id?: unknown; price?: unknown })
    .filter((b): b is { id: number; price: number | null } => Number.isSafeInteger(b.id) && (b.price === null || (Number.isSafeInteger(b.price) && (b.price as number) > 0 && (b.price as number) <= MAX_PRICE)));
  if (rows.length === 0 || rows.length > 500) return { ok: false, message: "元に戻す内容が読めません。" };
  const n = await withActor({ kind: "user", userId }, async (c) => {
    let k = 0;
    for (const r of rows) k += (await c.query(`UPDATE core.listing_children SET price = $2 WHERE id = $1 AND series_id = $3`, [r.id, r.price, seriesId])).rowCount ?? 0;
    return k;
  });
  return { ok: true, message: `${n} 件の売価を元に戻しました。` };
}
