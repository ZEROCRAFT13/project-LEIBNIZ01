import "server-only";
import type { PoolClient } from "pg";
import { query, withActor } from "@/lib/db";
import { monthRange, recentMonths } from "@/lib/gross-profit-calc";
import { getPricingSettings, getSeriesPricing } from "@/lib/listing/pricing";
import { bySku, partVariance, previousMonth, toTaxEx, variance } from "@/lib/listing/variance-calc";
import { createTask } from "@/lib/tasks";

// 出品台帳の見込みと実績の差（仕様書 F15 ⑥。画面：/listing/variance）
//   ・組立が終わったときに見込み原価を固める（freezeEstCost。組立の画面の処理から呼ぶ）
//   ・月ごと：その月に出荷した（FBA への納品・自社出荷）PC の見込みと実績、その月に仕入れた部品の見込み単価と実績の平均単価
//   ・毎月初めに代表へ ToDo「先月の見込みと実績の差を確認する」（毎時の処理から ensureVarianceTask）

/** 機種の見込み原価（税抜）と内訳。出品台帳の子の構成から作った機種でなければ null */
export async function estimateForSku(skuId: number): Promise<{ childId: number; estEx: number; lines: { label: string; name: string; qty: number; unit_ex: number | null }[] } | null> {
  const [c] = await query<{ id: number; series_id: number }>(`SELECT id::int AS id, series_id::int AS series_id FROM core.listing_children WHERE sku_id = $1`, [skuId]);
  if (!c) return null;
  const [p, st] = await Promise.all([getSeriesPricing(c.series_id), getPricingSettings()]);
  const row = p?.children.find((x) => x.id === c.id);
  if (!row || row.missing.length > 0) return null; // 単価のない部品があれば、見込みを固めない
  return {
    childId: c.id,
    estEx: toTaxEx(row.base, st.costIn, st.taxRate),
    lines: row.lines.map((l) => ({ label: l.label, name: l.name, qty: l.qty, unit_ex: l.unit === null ? null : toTaxEx(l.unit, st.costIn, st.taxRate) })),
  };
}

/** 組立が終わった個体の見込み原価を固める（呼ぶ側のトランザクションの中で。見込みが出せなければ何もしない） */
export async function freezeEstCost(client: PoolClient, unitId: number, skuId: number): Promise<void> {
  // 見込みの計算や記録でつまずいても、組立の完了は止めない（セーブポイントで切り離す）
  let e: Awaited<ReturnType<typeof estimateForSku>>;
  try {
    e = await estimateForSku(skuId);
  } catch {
    return;
  }
  if (!e) return;
  await client.query("SAVEPOINT est_cost");
  try {
    await client.query(
      `INSERT INTO core.unit_est_costs (unit_id, sku_id, child_id, est_cost_ex, lines) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (unit_id) DO NOTHING`,
      [unitId, skuId, e.childId, e.estEx, JSON.stringify(e.lines)],
    );
    await client.query("RELEASE SAVEPOINT est_cost");
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT est_cost");
  }
}

const ACTUAL_SQL = `(SELECT coalesce(sum(pi.cost_excl_tax + pi.alloc_cost), 0)::bigint FROM core.unit_parts up JOIN core.part_items pi ON pi.id = up.part_item_id
                      WHERE up.unit_id = u.id AND up.removed_at IS NULL)`;

export async function getVariance(month: string) {
  const range = monthRange(month);
  if (!range) return null;
  const st = await getPricingSettings();
  const units = await query<{ unitId: number; mgmtNo: string; skuId: number; code: string; name: string; est: string; actual: string }>(
    `SELECT u.id::int AS "unitId", u.mgmt_no AS "mgmtNo", u.sku_id::int AS "skuId", k.code, k.name, e.est_cost_ex AS est, ${ACTUAL_SQL} AS actual
       FROM core.units u JOIN core.unit_est_costs e ON e.unit_id = u.id JOIN core.skus k ON k.id = u.sku_id
      WHERE u.shipped_at >= $1 AND u.shipped_at < $2 AND u.asset_class = 'product'
      ORDER BY k.code, u.mgmt_no`,
    [range.start, range.end],
  );
  const rows = bySku(units.map((u) => ({ ...u, est: Number(u.est), actual: Number(u.actual) })));
  const total = variance(rows.reduce((t, r) => t + r.est, 0), rows.reduce((t, r) => t + r.actual, 0));
  // 部品ごと：出品用の部品にひもづけた型番の、その月に入荷した個品
  const parts = await query<{ id: number; name: string; category: string; est_cost: string | null; count: number; total: string }>(
    `SELECT p.id::int AS id, p.name, k.name AS category, p.est_cost,
            count(pi.id)::int AS count, coalesce(sum(pi.cost_excl_tax + pi.alloc_cost), 0)::bigint AS total
       FROM core.listing_parts p
       JOIN core.listing_categories k ON k.key = p.category_key
       JOIN core.listing_part_models lm ON lm.listing_part_id = p.id
       JOIN core.part_items pi ON pi.part_model_id = lm.part_model_id AND pi.received_at >= $1 AND pi.received_at < $2
      GROUP BY p.id, k.name, k.sort_order
      ORDER BY k.sort_order, p.name`,
    [range.start, range.end],
  );
  return {
    month,
    units: units.length,
    rows,
    total,
    parts: parts.map((p) => {
      const estUnitEx = p.est_cost === null ? null : toTaxEx(Number(p.est_cost), st.costIn, st.taxRate);
      return { id: p.id, name: p.name, category: p.category, estUnitEx, count: p.count, ...partVariance({ estUnitEx, count: p.count, totalActual: Number(p.total) }) };
    }),
    costIn: st.costIn,
  };
}

/** 直近12か月の推移（出荷した PC の見込みと実績の合計） */
export async function getVarianceTrend(now: Date = new Date()) {
  const months = recentMonths(now, 12).reverse();
  const first = monthRange(months[0])!;
  const last = monthRange(months[months.length - 1])!;
  const rows = await query<{ month: string; units: number; est: string; actual: string }>(
    `SELECT to_char(u.shipped_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM') AS month, count(*)::int AS units,
            sum(e.est_cost_ex)::bigint AS est, sum(${ACTUAL_SQL})::bigint AS actual
       FROM core.units u JOIN core.unit_est_costs e ON e.unit_id = u.id
      WHERE u.shipped_at >= $1 AND u.shipped_at < $2 AND u.asset_class = 'product'
      GROUP BY 1`,
    [first.start, last.end],
  );
  const by = new Map(rows.map((r) => [r.month, r]));
  return months.map((m) => {
    const r = by.get(m);
    return { month: m, units: r?.units ?? 0, ...variance(Number(r?.est ?? 0), Number(r?.actual ?? 0)) };
  });
}

/** 毎月初め：代表に「先月の見込みと実績の差を確認する」（月に1回。もう作ってあれば何もしない） */
export async function ensureVarianceTask(now: Date = new Date()): Promise<boolean> {
  const month = previousMonth(now);
  const ref = `listing-variance:${month}`;
  const [had] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.tasks WHERE source_kind = 'system' AND source_ref = $1`, [ref]);
  if (had.n > 0) return false;
  const [has] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.unit_est_costs`);
  if (has.n === 0) return false; // まだ見込みを固めた個体がない（出品台帳を使い始める前）
  const [y, m] = month.split("-");
  await withActor({ kind: "system" }, async (c) => {
    await createTask(c, { kind: "system" }, {
      title: `${Number(y)}年${Number(m)}月の見込みと実績の差を確認する`,
      description: `出品台帳 → 見込みと実績の差（/listing/variance?month=${month}）で、機種ごと・部品ごとの差を見てください。見込みは高めに置いているので、差は推移として見ます。`,
      roleCode: "ceo",
      sourceKind: "system",
      sourceRef: ref,
    });
  });
  return true;
}
