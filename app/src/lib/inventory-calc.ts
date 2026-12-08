// 在庫の評価（仕様書 F7「在庫の評価（棚卸）」）。DB から集めた数を区分ごとにまとめる。DB を使わないので、そのままテストできる。
//   ・社内の評価：部品1個ずつの原価（税抜の本体 ＋ 振り分けた諸費用）の合計
//   ・最終仕入原価法：型番ごとの直近の仕入れの1個の原価（諸費用込み）× 数。仕入れの記録がない型番は、部品1個ずつの原価で代える
//   ・未着品（発注済みでまだ在庫反映していない分）は、どちらも仕入れの額で（まだ在庫にないので）

export const INVENTORY_CATEGORIES = ["parts", "rma", "wip", "products", "in_transit"] as const;
export type InventoryCategory = (typeof INVENTORY_CATEGORIES)[number];

export const inventoryCategoryLabel: Record<InventoryCategory, string> = {
  parts: "部品（在庫）",
  rma: "部品（RMA中）",
  wip: "仕掛品（組立中・検品中）",
  products: "製品（出荷待ち・FBA への輸送中・FBA の倉庫）",
  in_transit: "未着品（発注済み・在庫反映前）",
};

/** 区分・型番ごとの部品の数と、部品1個ずつの原価の合計 */
export type ItemRow = { category: Exclude<InventoryCategory, "in_transit">; partModelId: number; count: number; actual: number };
/** 型番ごとの未着品の額 */
export type TransitRow = { partModelId: number; value: number };

export type Valuation = {
  categories: Record<InventoryCategory, { actual: number; lastCost: number }>;
  total: { actual: number; lastCost: number };
  /** 仕入れの記録がなく、最終仕入原価法でも部品1個ずつの原価で数えた型番の数 */
  fallbackModels: number;
};

export function summarizeValuation(items: ItemRow[], transit: TransitRow[], lastCosts: Map<number, number>): Valuation {
  const categories = Object.fromEntries(INVENTORY_CATEGORIES.map((c) => [c, { actual: 0, lastCost: 0 }])) as Valuation["categories"];
  const fallback = new Set<number>();
  for (const r of items) {
    const unit = lastCosts.get(r.partModelId);
    categories[r.category].actual += r.actual;
    if (unit === undefined) {
      fallback.add(r.partModelId);
      categories[r.category].lastCost += r.actual;
    } else {
      categories[r.category].lastCost += unit * r.count;
    }
  }
  for (const t of transit) {
    categories.in_transit.actual += t.value;
    categories.in_transit.lastCost += t.value;
  }
  const total = INVENTORY_CATEGORIES.reduce(
    (a, c) => ({ actual: a.actual + categories[c].actual, lastCost: a.lastCost + categories[c].lastCost }),
    { actual: 0, lastCost: 0 },
  );
  return { categories, total, fallbackModels: fallback.size };
}

/** 締める月：その日から見た前の月の1日（'YYYY-MM-01'） */
export function previousMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  return `${py}-${String(pm).padStart(2, "0")}-01`;
}

/** 締められる月か：'YYYY-MM-01' の形で、その月が今日より前に終わっている */
export function canCloseMonth(month: string, today: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])-01$/.test(month) && month.slice(0, 7) < today.slice(0, 7);
}
