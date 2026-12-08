// 在庫の評価のまとめ方（ダミーの数）
import { describe, expect, it } from "vitest";
import { canCloseMonth, previousMonth, summarizeValuation } from "@/lib/inventory-calc";

describe("在庫の評価", () => {
  it("区分ごとに、部品1個ずつの原価と最終仕入原価法の両方で合計する", () => {
    const v = summarizeValuation(
      [
        { category: "parts", partModelId: 1, count: 3, actual: 30_300 }, // 最終の単価 10,500
        { category: "parts", partModelId: 2, count: 2, actual: 5_000 }, // 仕入れの記録なし → 1個ずつの原価で
        { category: "rma", partModelId: 1, count: 1, actual: 9_900 },
        { category: "wip", partModelId: 1, count: 1, actual: 10_100 },
        { category: "products", partModelId: 1, count: 2, actual: 20_000 },
      ],
      [{ partModelId: 1, value: 50_000 }],
      new Map([[1, 10_500]]),
    );
    expect(v.categories).toEqual({
      parts: { actual: 35_300, lastCost: 31_500 + 5_000 },
      rma: { actual: 9_900, lastCost: 10_500 },
      wip: { actual: 10_100, lastCost: 10_500 },
      products: { actual: 20_000, lastCost: 21_000 },
      in_transit: { actual: 50_000, lastCost: 50_000 },
    });
    expect(v.total).toEqual({ actual: 125_300, lastCost: 128_500 });
    expect(v.fallbackModels).toBe(1);
  });

  it("何もなければ 0", () => {
    expect(summarizeValuation([], [], new Map()).total).toEqual({ actual: 0, lastCost: 0 });
  });
});

describe("月の締め", () => {
  it("前の月（年をまたぐ）", () => {
    expect(previousMonth("2026-12-01")).toBe("2026-11-01");
    expect(previousMonth("2027-01-15")).toBe("2026-12-01");
  });

  it("終わった月だけ締められる", () => {
    expect(canCloseMonth("2026-11-01", "2026-12-01")).toBe(true);
    expect(canCloseMonth("2026-12-01", "2026-12-31")).toBe(false);
    expect(canCloseMonth("2026-11-15", "2026-12-01")).toBe(false);
    expect(canCloseMonth("2026-13-01", "2027-12-01")).toBe(false);
  });
});
