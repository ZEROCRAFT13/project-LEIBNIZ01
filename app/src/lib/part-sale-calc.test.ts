// 部品の販売の金額（DB を使わない。数字は作り物）
import { describe, expect, it } from "vitest";
import { parseFee, saleTotals } from "@/lib/part-sale-calc";

describe("部品の販売の金額", () => {
  it("値段は原価（本体＋振り分けた諸費用）。消費税は小計×10%を切り捨て、振込手数料は税なしでのせる", () => {
    const t = saleTotals(
      [
        { partItemId: 1, costExclTax: 12345, allocCost: 101 },
        { partItemId: 2, costExclTax: 9000, allocCost: 0 },
      ],
      440,
    );
    expect(t).toEqual({
      items: [
        { partItemId: 1, cost: 12446, price: 12446 },
        { partItemId: 2, cost: 9000, price: 9000 },
      ],
      subtotal: 21446,
      tax: 2144, // 2,144.6 → 切り捨て
      fee: 440,
      total: 24030,
    });
  });

  it("部品がなければ0円（振込手数料だけ）", () => {
    expect(saleTotals([], 0)).toEqual({ items: [], subtotal: 0, tax: 0, fee: 0, total: 0 });
  });

  it("振込手数料の入力", () => {
    expect(parseFee("４４０円")).toEqual({ ok: true, value: 440 });
    expect(parseFee("")).toEqual({ ok: true, value: 0 });
    expect(parseFee("-1").ok).toBe(false);
    expect(parseFee("100001").ok).toBe(false);
  });
});
