// 見込みと実績の差の計算（DB なし。数字はすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { bySku, partVariance, previousMonth, toTaxEx, variance } from "./variance-calc";

describe("見込みと実績の差", () => {
  it("税込で入れた見込みは税抜に直す", () => {
    expect(toTaxEx(110000, "in", 10)).toBe(100000);
    expect(toTaxEx(110000, "ex", 10)).toBe(110000);
    expect(toTaxEx(12345, "in", 10)).toBe(11223);
  });
  it("差 ＝ 実績 − 見込み。率は見込みに対して", () => {
    expect(variance(170200, 165000)).toEqual({ est: 170200, actual: 165000, diff: -5200, pct: -5200 / 170200 });
    expect(variance(0, 100).pct).toBeNull();
  });
  it("機種ごとにまとめる", () => {
    const r = bySku([
      { skuId: 2, code: "B", name: "b", est: 100, actual: 90 },
      { skuId: 1, code: "A", name: "a", est: 200, actual: 210 },
      { skuId: 2, code: "B", name: "b", est: 100, actual: 95 },
    ]);
    expect(r.map((x) => [x.code, x.units, x.est, x.actual, x.diff])).toEqual([
      ["A", 1, 200, 210, 10],
      ["B", 2, 200, 185, -15],
    ]);
  });
  it("部品ごとの平均単価", () => {
    expect(partVariance({ estUnitEx: 50000, count: 3, totalActual: 140000 })).toEqual({ avgActual: 46667, diff: -3333, pct: -3333 / 50000 });
    expect(partVariance({ estUnitEx: 50000, count: 0, totalActual: 0 })).toEqual({ avgActual: null, diff: null, pct: null });
    expect(partVariance({ estUnitEx: null, count: 2, totalActual: 100 })).toEqual({ avgActual: 50, diff: null, pct: null });
  });
  it("前の月（日本時間）", () => {
    expect(previousMonth(new Date("2026-12-01T00:30:00+09:00"))).toBe("2026-11");
    expect(previousMonth(new Date("2027-01-01T00:30:00+09:00"))).toBe("2026-12");
    expect(previousMonth(new Date("2026-11-30T16:00:00Z"))).toBe("2026-11"); // 日本時間では 12/1
  });
});
