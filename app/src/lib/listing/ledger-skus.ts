import "server-only";
import { DatabaseError, type PoolClient } from "pg";
import { codeFromSellerSku } from "@/lib/amazon/listing-skus-calc";
import { query, withActor } from "@/lib/db";
import {
  planSlotChanges,
  resolveComposition,
  skuNameFor,
  skuSlotsFor,
  type CompCategory,
  type CompPart,
  type CompSeries,
  type CurrentSlot,
  type SkuSlotPlan,
  type SlotChanges,
} from "@/lib/listing/composition-calc";
import type { LedgerRule } from "@/lib/listing/ledger-import-calc";

// 出品台帳の子の構成から、機種（core.skus）と構成表を作る・そろえる（人がボタンを押したとき）。
//   ・作る：まだ機種がない子。機種コードはセラー SKU から、定価は売価、自社出荷の作り置きの目標は 0 台
//   ・つなぐ：同じセラー SKU の出品がもう機種にある（出品レポートから作った機種など）→ その機種を使い、構成表をそろえる
//   ・直す：構成表がシリーズの設定とちがう機種（同じ名前の枠は残して、数と型番だけ直す）
//   ・出品：セラー SKU が出品詳細レポートにあれば、その ASIN・出荷方法で出品をひもづける

export type PlanRow = {
  childId: number;
  seriesName: string;
  sku: string;
  action: "create" | "link" | "update" | "same" | "skip";
  /** 作る・つなぐ機種 */
  skuId: number | null;
  code: string;
  name: string;
  listPrice: number | null;
  slots: SkuSlotPlan[];
  changes: SlotChanges | null;
  /** 型番がまだひもづいていない枠 */
  emptySlots: string[];
  listing: { fulfillment: "fba" | "fbm"; asin: string } | null;
  reason: string | null;
};

export type LedgerSkuPlan = { rows: PlanRow[]; counts: Record<PlanRow["action"], number> };

export async function planLedgerSkus(): Promise<LedgerSkuPlan> {
  const [cats, parts, series, axes, fixed, children, sel, models, skus, listings, report, slots, options] = await Promise.all([
    query<{ key: string; name: string; part_category: string; max_qty: number; slots: number }>(`SELECT key, name, part_category, max_qty, slots FROM core.listing_categories ORDER BY sort_order, key`),
    query<{ id: number; key: string; name: string; category_key: string }>(`SELECT id::int AS id, key, name, category_key FROM core.listing_parts`),
    query<{ id: number; name: string; rules: LedgerRule[] }>(`SELECT id::int AS id, name, rules FROM core.listing_series ORDER BY sort_order, id`),
    query<{ id: number; series_id: number; key: string; name: string; category_key: string }>(
      `SELECT id::int AS id, series_id::int AS series_id, key, name, category_key FROM core.listing_axes ORDER BY sort_order, id`,
    ),
    query<{ series_id: number; slot_key: string; part_id: number; qty: number }>(
      `SELECT series_id::int AS series_id, slot_key, listing_part_id::int AS part_id, qty FROM core.listing_series_fixed`,
    ),
    query<{ id: number; series_id: number; sku: string; sku_id: number | null; enabled: boolean; price: string | null; overrides: CompSeriesChild["overrides"] }>(
      `SELECT id::int AS id, series_id::int AS series_id, sku, sku_id::int AS sku_id, enabled, price, overrides FROM core.listing_children ORDER BY sort_order, id`,
    ),
    query<{ child_id: number; axis_id: number; part_id: number; qty: number }>(
      `SELECT child_id::int AS child_id, axis_id::int AS axis_id, listing_part_id::int AS part_id, qty FROM core.listing_child_parts`,
    ),
    query<{ listing_part_id: number; part_model_id: number }>(
      `SELECT x.listing_part_id::int AS listing_part_id, x.part_model_id::int AS part_model_id FROM core.listing_part_models x JOIN core.part_models m ON m.id = x.part_model_id WHERE m.active`,
    ),
    query<{ id: number; code: string; list_price: string | null }>(`SELECT id::int AS id, code, list_price FROM core.skus`),
    query<{ seller_sku: string; sku_id: number }>(`SELECT seller_sku, sku_id::int AS sku_id FROM core.amazon_listings`),
    query<{ seller_sku: string; asin: string | null; fulfillment: "fba" | "fbm" }>(`SELECT seller_sku, asin, fulfillment FROM core.amazon_report_listings WHERE gone_at IS NULL`),
    query<{ id: number; sku_id: number; slot: string; category: string; qty: number; required: boolean; any_part: boolean }>(
      `SELECT s.id::int AS id, s.sku_id::int AS sku_id, s.slot, s.category, s.qty, s.required, s.any_part FROM core.sku_slots s
        WHERE s.sku_id IN (SELECT sku_id FROM core.listing_children WHERE sku_id IS NOT NULL UNION SELECT sku_id FROM core.amazon_listings)`,
    ),
    query<{ slot_id: number; part_model_id: number }>(
      `SELECT o.slot_id::int AS slot_id, o.part_model_id::int AS part_model_id FROM core.sku_slot_options o JOIN core.sku_slots s ON s.id = o.slot_id
        WHERE s.sku_id IN (SELECT sku_id FROM core.listing_children WHERE sku_id IS NOT NULL UNION SELECT sku_id FROM core.amazon_listings)`,
    ),
  ]);
  const categories: CompCategory[] = cats.map((c) => ({ key: c.key, name: c.name, partCategory: c.part_category, maxQty: c.max_qty, slots: c.slots }));
  const partMap = new Map<number, CompPart>(parts.map((p) => [p.id, { id: p.id, key: p.key, name: p.name, categoryKey: p.category_key }]));
  const modelsByPart = new Map<number, number[]>();
  for (const m of models) modelsByPart.set(m.listing_part_id, [...(modelsByPart.get(m.listing_part_id) ?? []), m.part_model_id]);
  const selByChild = new Map<number, { axisId: number; partId: number; qty: number }[]>();
  for (const x of sel) selByChild.set(x.child_id, [...(selByChild.get(x.child_id) ?? []), { axisId: x.axis_id, partId: x.part_id, qty: x.qty }]);
  const listingBySeller = new Map(listings.map((l) => [l.seller_sku, l.sku_id]));
  const reportBySeller = new Map(report.map((r) => [r.seller_sku, r]));
  const skuById = new Map(skus.map((k) => [k.id, k]));
  const optsBySlot = new Map<number, number[]>();
  for (const o of options) optsBySlot.set(o.slot_id, [...(optsBySlot.get(o.slot_id) ?? []), o.part_model_id]);
  const slotsBySku = new Map<number, CurrentSlot[]>();
  for (const s of slots)
    slotsBySku.set(s.sku_id, [
      ...(slotsBySku.get(s.sku_id) ?? []),
      { id: s.id, slot: s.slot, category: s.category, qty: s.qty, required: s.required, anyPart: s.any_part, options: (optsBySlot.get(s.id) ?? []).sort((a, b) => a - b) },
    ]);
  const usedCodes = new Set(skus.map((k) => k.code.toUpperCase()));
  const skuCount = new Map<string, number>();
  for (const c of children) if (c.enabled && c.sku) skuCount.set(c.sku, (skuCount.get(c.sku) ?? 0) + 1);
  const claimed = new Map<number, number>(); // 機種 → それを使う子（2つの子が同じ機種を指さないように）
  for (const c of children) if (c.sku_id) claimed.set(c.sku_id, c.id);

  const rows: PlanRow[] = [];
  for (const s of series) {
    const compSeries: CompSeries = {
      name: s.name,
      axes: axes.filter((a) => a.series_id === s.id).map((a) => ({ id: a.id, key: a.key, name: a.name, categoryKey: a.category_key })),
      fixed: fixed.filter((f) => f.series_id === s.id).map((f) => ({ slotKey: f.slot_key, partId: f.part_id, qty: f.qty })),
      rules: s.rules,
    };
    for (const c of children.filter((x) => x.series_id === s.id)) {
      const base = { childId: c.id, seriesName: s.name, sku: c.sku, skuId: c.sku_id, code: "", name: "", listPrice: c.price === null ? null : Number(c.price), slots: [], changes: null, emptySlots: [], listing: null };
      if (!c.enabled) {
        if (!c.sku_id) continue; // 出品しない子で、機種もないものは出さない
        rows.push({ ...base, action: "skip", code: skuById.get(c.sku_id)?.code ?? "", reason: "出品しない構成（機種はそのまま）" });
        continue;
      }
      const r = resolveComposition(categories, partMap, compSeries, { sel: selByChild.get(c.id) ?? [], overrides: c.overrides ?? {} });
      if (r.missingAxes.length > 0) {
        rows.push({ ...base, action: "skip", reason: `バリエーション項目の値がない：${r.missingAxes.join("・")}` });
        continue;
      }
      if (r.excluded) {
        rows.push({ ...base, action: "skip", reason: "ルールで「組み合わせ不可」の構成" });
        continue;
      }
      if (!c.sku) {
        rows.push({ ...base, action: "skip", reason: "SKU が空（台帳で SKU を決めてから取り込み直してください）" });
        continue;
      }
      if ((skuCount.get(c.sku) ?? 0) > 1) {
        rows.push({ ...base, action: "skip", reason: `同じ SKU（${c.sku}）の構成が2つ以上あります` });
        continue;
      }
      const desired = skuSlotsFor(r.slots, categories, modelsByPart);
      const emptySlots = desired.filter((d) => d.required && d.options.length === 0).map((d) => d.slot);
      const rep = reportBySeller.get(c.sku);
      const listing = rep?.asin && !listingBySeller.has(c.sku) ? { fulfillment: rep.fulfillment, asin: rep.asin } : null;
      const name = skuNameFor(s.name, r.slots, partMap);
      let skuId = c.sku_id;
      let action: PlanRow["action"];
      if (!skuId) {
        const found = listingBySeller.get(c.sku);
        if (found && claimed.has(found) && claimed.get(found) !== c.id) {
          rows.push({ ...base, action: "skip", reason: `同じ SKU の機種（${skuById.get(found)?.code}）は、ほかの構成が使っています` });
          continue;
        }
        if (found) {
          skuId = found;
          claimed.set(found, c.id);
          action = "link";
        } else action = "create";
      } else action = "update";
      const changes = skuId ? planSlotChanges(slotsBySku.get(skuId) ?? [], desired) : null;
      const priceChanged = skuId ? c.price !== null && Number(skuById.get(skuId)?.list_price ?? -1) !== Number(c.price) : false;
      if (action === "update" && changes?.same && !priceChanged && !listing) action = "same";
      rows.push({
        ...base,
        action,
        skuId,
        code: skuId ? (skuById.get(skuId)?.code ?? "") : codeFromSellerSku(c.sku, usedCodes, rep?.asin ?? "X"),
        name,
        slots: desired,
        changes,
        emptySlots,
        listing,
        reason: null,
      });
    }
  }
  const counts = { create: 0, link: 0, update: 0, same: 0, skip: 0 };
  for (const r of rows) counts[r.action] += 1;
  return { rows, counts };
}

type CompSeriesChild = { overrides: { fx?: Record<string, string>; fq?: Record<string, number> } };

async function insertSlot(c: PoolClient, skuId: number, s: SkuSlotPlan, order: number) {
  const {
    rows: [slot],
  } = await c.query<{ id: number }>(
    `INSERT INTO core.sku_slots (sku_id, slot, category, qty, sort_order, required, any_part) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id::int AS id`,
    [skuId, s.slot, s.category, s.qty, order, s.required, s.anyPart],
  );
  for (const m of s.options) await c.query(`INSERT INTO core.sku_slot_options (slot_id, part_model_id) VALUES ($1, $2)`, [slot.id, m]);
}

async function applyChanges(c: PoolClient, skuId: number, row: PlanRow) {
  const ch = row.changes!;
  for (const s of ch.remove) await c.query(`DELETE FROM core.sku_slots WHERE id = $1`, [s.id]);
  for (const u of ch.update) await c.query(`UPDATE core.sku_slots SET qty = $2, required = $3 WHERE id = $1`, [u.id, u.qty, u.required]);
  for (const o of ch.options) {
    for (const m of o.remove) await c.query(`DELETE FROM core.sku_slot_options WHERE slot_id = $1 AND part_model_id = $2`, [o.id, m]);
    for (const m of o.add) await c.query(`INSERT INTO core.sku_slot_options (slot_id, part_model_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [o.id, m]);
  }
  for (const s of ch.add) await insertSlot(c, skuId, s, row.slots.findIndex((x) => x.slot === s.slot) + 1);
  // 並び順を決めた順にそろえる
  for (const [i, s] of row.slots.entries()) await c.query(`UPDATE core.sku_slots SET sort_order = $3 WHERE sku_id = $1 AND slot = $2 AND sort_order <> $3`, [skuId, s.slot, i + 1]);
}

async function addListing(c: PoolClient, skuId: number, sellerSku: string, l: NonNullable<PlanRow["listing"]>) {
  const cur = await c.query<{ fulfillment: string }>(`SELECT fulfillment FROM core.amazon_listings WHERE sku_id = $1 AND active`, [skuId]);
  if (cur.rows.some((x) => x.fulfillment === l.fulfillment)) return false; // 同じ出荷方法の出品がもうある
  await c.query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, $2, $3, $4)`, [skuId, l.fulfillment, sellerSku, l.asin]);
  const kinds = new Set([...cur.rows.map((x) => x.fulfillment), l.fulfillment]);
  await c.query(`UPDATE core.skus SET amazon_fulfillment = $2 WHERE id = $1`, [skuId, kinds.size === 2 ? "both" : l.fulfillment]);
  return true;
}

function why(e: unknown): string {
  if (e instanceof DatabaseError) {
    if (e.code === "P0001") return e.message;
    if (e.code === "23505") return e.constraint === "skus_code_key" ? "同じ機種コードがあります" : "セラー SKU がもう使われています";
    if (e.code === "23514") return "登録できない値がありました";
  }
  throw e;
}

/** 案どおりに、機種を作る・つなぐ・直す（1つの機種ごとに1つのトランザクション。失敗したものは理由を返す） */
export async function applyLedgerSkus(userId: number): Promise<{ ok: boolean; message: string; failed: string[] }> {
  const plan = await planLedgerSkus();
  const todo = plan.rows.filter((r) => r.action === "create" || r.action === "link" || r.action === "update");
  const done = { create: 0, link: 0, update: 0 };
  const failed: string[] = [];
  for (const row of todo) {
    try {
      await withActor({ kind: "user", userId }, async (c) => {
        let skuId = row.skuId;
        if (row.action === "create") {
          const r = await c.query<{ id: number }>(
            `INSERT INTO core.skus (code, name, list_price, active, kind, fbm_stock_target) VALUES ($1, $2, $3, true, 'pc', 0) RETURNING id::int AS id`,
            [row.code, row.name, row.listPrice],
          );
          skuId = r.rows[0].id;
          for (const [i, s] of row.slots.entries()) await insertSlot(c, skuId, s, i + 1);
        } else {
          await applyChanges(c, skuId!, row);
          if (row.listPrice !== null) await c.query(`UPDATE core.skus SET list_price = $2 WHERE id = $1 AND list_price IS DISTINCT FROM $2`, [skuId, row.listPrice]);
        }
        if (row.action !== "update") await c.query(`UPDATE core.listing_children SET sku_id = $2 WHERE id = $1`, [row.childId, skuId]);
        if (row.listing) await addListing(c, skuId!, row.sku, row.listing);
      });
      done[row.action as keyof typeof done] += 1;
    } catch (e) {
      failed.push(`${row.code || row.sku}：${why(e)}`);
    }
  }
  if (todo.length === 0) return { ok: false, message: "作る・直す機種はありません。", failed };
  return {
    ok: failed.length === 0,
    message: `機種を ${done.create} 件作り、${done.link} 件を今ある機種につなぎ、${done.update} 件の構成表を直しました。${failed.length > 0 ? `${failed.length} 件はできませんでした。` : ""}`,
    failed,
  };
}
