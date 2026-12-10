import "server-only";
import {
  monthRange,
  profitRow,
  recentMonths,
  standardCost,
  type ProfitRow,
  type SlotCostInput,
  type StandardCost,
} from "@/lib/gross-profit-calc";
import { query } from "@/lib/db";

// 月ごと・機種ごとの売上と粗利（画面用。読むだけ）。
//   売上・手数料は、取り込んだ Amazon の取引（posted_at が日本時間でその月）から。セラー SKU で機種に当てる
//   原価は gross-profit-calc の順（実際 → 仕入れの平均 → 仮の単価）。仕入れの平均は、その月の終わりまでの90日
//   セラー SKU のない取引（広告費・月額の手数料など）は機種に割り振らず「機種に割り振らない費用」に出す

type Sums = { sales: number; promotion: number; refund: number; amazonFees: number; fbaFees: number; ads: number; other: number };

export type MissingPart = { slot: string; partModelId: number; modelNo: string; name: string };

export type SkuProfit = {
  skuId: number | null;
  code: string;
  name: string;
  /** pc … PC、parts … 部品の出品、null … 機種に登録していない出品 */
  kind: "pc" | "parts" | null;
  sellerSkus: string[];
  sums: Sums;
  standard: StandardCost;
  missingParts: MissingPart[];
  row: ProfitRow;
};

export type MonthProfit = {
  month: string;
  rows: SkuProfit[];
  /** セラー SKU のない取引（広告費など） */
  unallocated: Sums & { total: number };
  totals: { units: number; revenue: number; fees: number; gross: number; grossComplete: boolean; afterUnallocated: number };
};

const zero = (): Sums => ({ sales: 0, promotion: 0, refund: 0, amazonFees: 0, fbaFees: 0, ads: 0, other: 0 });

export async function getMonthProfit(month: string): Promise<MonthProfit | null> {
  const range = monthRange(month);
  if (!range) return null;

  // 1. セラー SKU ごとの台数と金額（台数は売上のある取引の数量だけ）
  const bySeller = await query<Sums & { sellerSku: string | null; units: number; orders: string[] }>(
    `WITH tx AS (
       SELECT t.id, t.seller_sku, t.order_no, t.quantity,
              coalesce(sum(l.amount) FILTER (WHERE l.category = 'sales'), 0) AS sales,
              coalesce(sum(l.amount) FILTER (WHERE l.category = 'promotion'), 0) AS promotion,
              coalesce(sum(l.amount) FILTER (WHERE l.category = 'refund'), 0) AS refund,
              coalesce(sum(l.amount) FILTER (WHERE l.category = 'amazon_fees'), 0) AS amazon_fees,
              coalesce(sum(l.amount) FILTER (WHERE l.category = 'fba_fees'), 0) AS fba_fees,
              coalesce(sum(l.amount) FILTER (WHERE l.category = 'ads'), 0) AS ads,
              coalesce(sum(l.amount) FILTER (WHERE l.category = 'other'), 0) AS other
         FROM core.amazon_transactions t JOIN core.amazon_transaction_lines l ON l.transaction_id = t.id
        WHERE t.posted_at >= $1 AND t.posted_at < $2
        GROUP BY t.id)
     SELECT seller_sku AS "sellerSku",
            coalesce(sum(quantity) FILTER (WHERE sales > 0), 0)::int AS units,
            coalesce(array_agg(DISTINCT order_no) FILTER (WHERE sales > 0 AND order_no IS NOT NULL), '{}') AS orders,
            sum(sales)::bigint AS sales, sum(promotion)::bigint AS promotion, sum(refund)::bigint AS refund,
            sum(amazon_fees)::bigint AS "amazonFees", sum(fba_fees)::bigint AS "fbaFees",
            sum(ads)::bigint AS ads, sum(other)::bigint AS other
       FROM tx
      GROUP BY seller_sku`,
    [range.start, range.end],
  );

  // 2. セラー SKU → 機種（止めた出品も含む）
  const listings = await query<{ sellerSku: string; skuId: number; code: string; name: string; kind: "pc" | "parts" }>(
    `SELECT l.seller_sku AS "sellerSku", s.id AS "skuId", s.code, s.name, s.kind
       FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id`,
  );
  const listingOf = new Map(listings.map((l) => [l.sellerSku, l]));

  type Acc = { skuId: number | null; code: string; name: string; kind: "pc" | "parts" | null; sellerSkus: string[]; sums: Sums; units: number; orders: string[] };
  const acc = new Map<string, Acc>();
  const unallocated = zero();
  for (const r of bySeller) {
    if (!r.sellerSku) {
      for (const k of Object.keys(unallocated) as (keyof Sums)[]) unallocated[k] += r[k];
      continue;
    }
    const l = listingOf.get(r.sellerSku);
    const key = l ? `sku:${l.skuId}` : `seller:${r.sellerSku}`;
    const a =
      acc.get(key) ??
      ({
        skuId: l?.skuId ?? null,
        kind: l?.kind ?? null,
        code: l?.code ?? r.sellerSku,
        name: l?.name ?? "（機種に登録されていない出品）",
        sellerSkus: [],
        sums: zero(),
        units: 0,
        orders: [],
      } satisfies Acc);
    a.sellerSkus.push(r.sellerSku);
    for (const k of Object.keys(a.sums) as (keyof Sums)[]) a.sums[k] += r[k];
    a.units += r.units;
    a.orders.push(...r.orders);
    acc.set(key, a);
  }
  const skuIds = [...acc.values()].flatMap((a) => (a.skuId === null ? [] : [a.skuId]));

  // 3. 実際の原価：注文にひもづいた個体のうち、必須の枠がすべて埋まっているもの
  const orders = [...acc.values()].flatMap((a) => a.orders);
  const actual =
    orders.length === 0
      ? []
      : await query<{ skuId: number; cost: number }>(
          `SELECT u.sku_id AS "skuId", sum(pi.cost_excl_tax + pi.alloc_cost)::bigint AS cost
             FROM core.orders o
             JOIN core.order_units ou ON ou.order_id = o.id AND ou.unlinked_at IS NULL
             JOIN core.units u ON u.id = ou.unit_id
             JOIN core.unit_parts up ON up.unit_id = u.id AND up.removed_at IS NULL
             JOIN core.part_items pi ON pi.id = up.part_item_id
            WHERE o.channel = 'amazon' AND o.external_order_no = ANY($1::text[])
              AND NOT EXISTS (
                SELECT 1 FROM core.sku_slots s
                 WHERE s.sku_id = u.sku_id AND s.required AND NOT s.any_part
                   AND (SELECT count(*) FROM core.unit_parts x
                         WHERE x.unit_id = u.id AND x.removed_at IS NULL AND x.slot = s.slot) < s.qty)
            GROUP BY u.sku_id, u.id
            ORDER BY u.id`,
          [orders],
        );

  // 4. 構成表からの見積もり：必須の枠（自由枠を除く）ごとに、仕入れの平均（月末までの90日）と仮の単価
  const endDate = new Date(range.end.getTime() + 9 * 3600_000).toISOString().slice(0, 10);
  const slots =
    skuIds.length === 0
      ? []
      : await query<SlotCostInput & { skuId: number; options: { id: number; modelNo: string; name: string; hasCost: boolean }[] }>(
          `SELECT s.sku_id AS "skuId", s.slot, s.qty,
                  coalesce(pl.qty, 0)::int AS "purchasedQty", coalesce(pl.amount, 0)::bigint AS "purchasedAmount",
                  coalesce((SELECT array_agg(pm.provisional_cost::int ORDER BY pm.id)
                              FROM core.sku_slot_options o JOIN core.part_models pm ON pm.id = o.part_model_id
                             WHERE o.slot_id = s.id AND pm.provisional_cost IS NOT NULL), '{}') AS provisionals,
                  coalesce((SELECT json_agg(json_build_object('id', pm.id, 'modelNo', pm.model_no, 'name', pm.name,
                                                              'hasCost', pm.provisional_cost IS NOT NULL) ORDER BY pm.id)
                              FROM core.sku_slot_options o JOIN core.part_models pm ON pm.id = o.part_model_id
                             WHERE o.slot_id = s.id), '[]') AS options
             FROM core.sku_slots s
             LEFT JOIN LATERAL (
               SELECT sum(l.qty) AS qty, sum(l.qty * (l.unit_price - l.unit_tax) + l.alloc_excl_tax) AS amount
                 FROM core.purchase_lines l JOIN core.purchases p ON p.id = l.purchase_id
                WHERE p.status <> 'cancelled'
                  AND p.ordered_on >= $2::date - 90 AND p.ordered_on < $2::date
                  AND l.part_model_id IN (SELECT o.part_model_id FROM core.sku_slot_options o WHERE o.slot_id = s.id)
             ) pl ON true
            WHERE s.sku_id = ANY($1::bigint[]) AND s.required AND NOT s.any_part
            ORDER BY s.sku_id, s.sort_order, s.id`,
          [skuIds, endDate],
        );

  const rows: SkuProfit[] = [...acc.values()].map((a) => {
    const mine = a.skuId === null ? [] : slots.filter((s) => s.skuId === a.skuId);
    const standard = standardCost(mine);
    const missingParts = mine
      .filter((s) => standard.missing.includes(s.slot))
      .flatMap((s) => s.options.map((o) => ({ slot: s.slot, partModelId: o.id, modelNo: o.modelNo, name: o.name })));
    const row = profitRow({
      units: a.units,
      sales: a.sums.sales,
      promotion: a.sums.promotion,
      refund: a.sums.refund,
      amazonFees: a.sums.amazonFees,
      fbaFees: a.sums.fbaFees,
      other: a.sums.other + a.sums.ads, // 出品にひもづいた広告費があれば、その機種で引く
      actualCosts: a.skuId === null ? [] : actual.filter((x) => x.skuId === a.skuId).map((x) => x.cost),
      standard,
    });
    return { skuId: a.skuId, code: a.code, name: a.name, kind: a.kind, sellerSkus: a.sellerSkus.sort(), sums: a.sums, standard, missingParts, row };
  });
  rows.sort((x, y) => y.row.units - x.row.units || x.code.localeCompare(y.code));

  const unallocatedTotal = Object.values(unallocated).reduce((s, v) => s + v, 0);
  const gross = rows.reduce((s, r) => s + (r.row.gross ?? 0), 0);
  return {
    month,
    rows,
    unallocated: { ...unallocated, total: unallocatedTotal },
    totals: {
      units: rows.reduce((s, r) => s + r.row.units, 0),
      revenue: rows.reduce((s, r) => s + r.row.revenue, 0),
      fees: rows.reduce((s, r) => s + r.row.fees, 0),
      gross,
      grossComplete: rows.every((r) => r.row.gross !== null),
      afterUnallocated: gross + unallocatedTotal,
    },
  };
}

/** 画面で選べる月（日本時間の今月から6か月分） */
export function profitMonths(): string[] {
  return recentMonths(new Date(), 6);
}
