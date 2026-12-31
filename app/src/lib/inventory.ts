import "server-only";
import { query, withActor } from "@/lib/db";
import { agentBalances } from "@/lib/imports";
import { canCloseMonth, previousMonth, summarizeValuation, type ItemRow, type TransitRow, type Valuation } from "@/lib/inventory-calc";

// 在庫の評価をいつでも出し、毎月締める（仕様書 F7「在庫の評価（棚卸）」）。数は DB から集め、まとめは inventory-calc。

type Result = { ok: true; message: string } | { ok: false; message: string };

/** 区分・型番ごとの部品の数と原価（税抜の本体 ＋ 振り分けた諸費用） */
async function itemRows(): Promise<ItemRow[]> {
  return query<ItemRow>(
    `WITH counted AS (
       SELECT i.part_model_id, i.cost_excl_tax + i.alloc_cost AS cost,
              CASE
                WHEN i.status = 'in_stock' AND i.asset_class = 'parts_inventory' THEN 'parts'
                WHEN i.status = 'in_rma' THEN 'rma'
                WHEN i.status = 'installed' AND u.status IN ('assembling', 'inspecting') THEN 'wip'
                WHEN i.status = 'installed' AND u.status IN ('ready', 'inbound_to_fba', 'at_fba') THEN 'products'
              END AS category
         FROM core.part_items i
         LEFT JOIN core.unit_parts up ON up.part_item_id = i.id AND up.removed_at IS NULL
         LEFT JOIN core.units u ON u.id = up.unit_id AND u.asset_class = 'product'
     )
     SELECT category, part_model_id AS "partModelId", count(*)::int AS count, sum(cost)::bigint AS actual
       FROM counted WHERE category IS NOT NULL
      GROUP BY category, part_model_id`,
  );
}

/** 未着品：発注済みでまだ在庫反映していない分（届かないと閉じた分は除く）の、税抜の本体と、まだ部品に当てていない諸費用 */
async function transitRows(): Promise<TransitRow[]> {
  return query<TransitRow>(
    `SELECT l.part_model_id AS "partModelId",
            sum(r.remaining * (l.unit_price - l.unit_tax)
                + CASE WHEN l.alloc_excl_tax >= 0 THEN greatest(l.alloc_excl_tax - r.assigned, 0) ELSE least(l.alloc_excl_tax - r.assigned, 0) END)::bigint AS value
       FROM core.purchase_lines l
       JOIN core.purchases p ON p.id = l.purchase_id AND p.status <> 'cancelled'
       CROSS JOIN LATERAL (
         SELECT l.qty - l.closed_qty - count(i.id) AS remaining, coalesce(sum(i.alloc_cost), 0) AS assigned
           FROM core.part_items i WHERE i.purchase_line_id = l.id
       ) r
      WHERE l.part_model_id IS NOT NULL AND r.remaining > 0
      GROUP BY l.part_model_id`,
  );
}

/** 型番ごとの直近の仕入れの1個の原価（税抜の本体 ＋ 振り分けた諸費用 ÷ 届く数。円未満切り捨て） */
export async function lastCosts(partModelId: number | null = null): Promise<Map<number, number>> {
  const rows = await query<{ partModelId: number; unit: number }>(
    `SELECT DISTINCT ON (l.part_model_id) l.part_model_id AS "partModelId",
            (l.unit_price - l.unit_tax) + l.alloc_excl_tax / greatest(l.qty - l.closed_qty, 1) AS unit
       FROM core.purchase_lines l JOIN core.purchases p ON p.id = l.purchase_id AND p.status <> 'cancelled'
      WHERE l.part_model_id IS NOT NULL AND ($1::bigint IS NULL OR l.part_model_id = $1)
      ORDER BY l.part_model_id, p.ordered_on DESC, l.id DESC`,
    [partModelId],
  );
  return new Map(rows.map((r) => [r.partModelId, r.unit]));
}

export type ModelRow = { partModelId: number; name: string; modelNo: string; count: number; actual: number; lastUnit: number | null };
export type InventoryView = Valuation & { prepaid: number; byModel: ModelRow[] };

/** 今の在庫の評価 */
export async function getValuation(): Promise<InventoryView> {
  const [items, transit, last, balances] = await Promise.all([itemRows(), transitRows(), lastCosts(), agentBalances()]);
  const v = summarizeValuation(items, transit, last);
  const names = await query<{ id: number; name: string; modelNo: string }>(
    `SELECT id, name, model_no AS "modelNo" FROM core.part_models WHERE id = ANY($1)`,
    [[...new Set(items.map((r) => r.partModelId))]],
  );
  const byModel = new Map<number, ModelRow>();
  for (const r of items) {
    const n = names.find((x) => x.id === r.partModelId);
    const m = byModel.get(r.partModelId) ?? {
      partModelId: r.partModelId,
      name: n?.name ?? "",
      modelNo: n?.modelNo ?? "",
      count: 0,
      actual: 0,
      lastUnit: last.get(r.partModelId) ?? null,
    };
    m.count += r.count;
    m.actual += r.actual;
    byModel.set(r.partModelId, m);
  }
  return {
    ...v,
    prepaid: balances.reduce((a, b) => a + b.balance, 0),
    byModel: [...byModel.values()].sort((a, b) => b.actual - a.actual),
  };
}

export type CloseRow = { month: string; values: { categories: Valuation["categories"]; total: Valuation["total"]; prepaid: number }; closedAt: Date; closedBy: string };

export async function listCloses(limit = 24): Promise<CloseRow[]> {
  return query<CloseRow>(
    `SELECT c.month, c.values, c.closed_at AS "closedAt", coalesce(u.display_name, '自動') AS "closedBy"
       FROM core.inventory_closes c LEFT JOIN core.users u ON u.id = c.closed_by
      ORDER BY c.month DESC LIMIT $1`,
    [limit],
  );
}

export type LateRow = { month: string; count: number; actual: number; lastCost: number };

/**
 * 締めたあとで「その月の末にもうあった」と入れた部品（仕入れの記録なしの登録。取り消した分は除く）。締めた額には入っていないので、並べて出す。
 * 締める前に入れた分は、締めた額に入っているので数えない。最終仕入原価法の単価は、その月の末までの直近の仕入れ（なければ入れた原価）
 */
export async function lateStock(): Promise<LateRow[]> {
  return query<LateRow>(
    `SELECT c.month, sum(e.qty)::int AS count, sum(e.qty * e.unit_cost)::bigint AS actual,
            sum(e.qty * coalesce(b.unit, e.unit_cost))::bigint AS "lastCost"
       FROM core.inventory_closes c
       JOIN core.manual_stock_entries e ON e.held_from_month <= c.month AND e.created_at > c.closed_at AND e.cancelled_at IS NULL
       LEFT JOIN LATERAL (
         SELECT (l.unit_price - l.unit_tax) + l.alloc_excl_tax / greatest(l.qty - l.closed_qty, 1) AS unit
           FROM core.purchase_lines l JOIN core.purchases p ON p.id = l.purchase_id AND p.status <> 'cancelled'
          WHERE l.part_model_id = e.part_model_id AND p.ordered_on < c.month + interval '1 month'
          ORDER BY p.ordered_on DESC, l.id DESC LIMIT 1
       ) b ON true
      GROUP BY c.month ORDER BY c.month DESC`,
  );
}

/** 月を締める（今の評価を、その月の評価として保存する）。終わった月だけ。同じ月は1回だけ */
export async function closeMonth(actor: { kind: "system" } | { kind: "user"; userId: number }, month: string, today: string): Promise<Result> {
  if (!canCloseMonth(month, today)) return { ok: false, message: "締められるのは、終わった月だけです。" };
  const v = await getValuation();
  const values = { categories: v.categories, total: v.total, prepaid: v.prepaid };
  return withActor(actor, async (c) => {
    const r = await c.query(
      `INSERT INTO core.inventory_closes (month, values, closed_by_kind, closed_by) VALUES ($1, $2, $3, $4) ON CONFLICT (month) DO NOTHING`,
      [month, JSON.stringify(values), actor.kind, actor.kind === "user" ? actor.userId : null],
    );
    if (r.rowCount !== 1) return { ok: false, message: `${month.slice(0, 7)} は、もう締めてあります。` };
    return { ok: true, message: `${month.slice(0, 7)} を締めました（在庫 ${v.total.actual.toLocaleString("ja-JP")}円）。` };
  });
}

/**
 * 毎日の見回りで、月の初め（1〜3日）に前の月がまだ締まっていなければ締める（その時点の評価で）。
 * 4日より後は、その時点の評価が前の月末から離れるので自動では締めない（画面から締める）
 */
export async function autoClosePreviousMonth(today: string): Promise<boolean> {
  if (Number(today.slice(8, 10)) > 3) return false;
  const month = previousMonth(today);
  const [done] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.inventory_closes WHERE month = $1`, [month]);
  if (done.n > 0) return false;
  const r = await closeMonth({ kind: "system" }, month, today);
  return r.ok;
}
