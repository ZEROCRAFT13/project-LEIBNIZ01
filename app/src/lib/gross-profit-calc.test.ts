// 機種ごとの粗利の計算（DB を使わない。ダミーの数字）。金額は円の整数（ルール5・10）
import { describe, expect, it } from "vitest";
import { monthRange, profitRow, recentMonths, slotCost, standardCost, worseSource } from "@/lib/gross-profit-calc";

describe("枠ごとの原価", () => {
  it("仕入れがあれば、仕入れの平均（税抜）× 枠の数。端数は1円に丸める", () => {
    expect(slotCost({ slot: "GPU", qty: 1, purchasedQty: 3, purchasedAmount: 300_001, provisionals: [90_000] })).toEqual({
      slot: "GPU",
      cost: 100_000,
      source: "purchase",
    });
    expect(slotCost({ slot: "MEMORY", qty: 2, purchasedQty: 3, purchasedAmount: 25_000, provisionals: [] })).toEqual({
      slot: "MEMORY",
      cost: 16_667,
      source: "purchase",
    });
  });

  it("仕入れがなければ、型番の仮の単価の平均 × 枠の数。どちらもなければ単価なし", () => {
    expect(slotCost({ slot: "GPU", qty: 1, purchasedQty: 0, purchasedAmount: 0, provisionals: [98_000, 102_000] })).toEqual({
      slot: "GPU",
      cost: 100_000,
      source: "provisional",
    });
    expect(slotCost({ slot: "CASE", qty: 1, purchasedQty: 0, purchasedAmount: 0, provisionals: [] })).toEqual({
      slot: "CASE",
      cost: null,
      source: "missing",
    });
  });
});

describe("構成表から1台の原価", () => {
  const gpu = { slot: "GPU", qty: 1, purchasedQty: 2, purchasedAmount: 200_000, provisionals: [] };
  const mem = { slot: "MEMORY", qty: 2, purchasedQty: 0, purchasedAmount: 0, provisionals: [6_000] };
  const box = { slot: "CASE", qty: 1, purchasedQty: 0, purchasedAmount: 0, provisionals: [] };

  it("枠ごとの原価を足す。どれか1つでも仮の単価なら「仮の単価」", () => {
    expect(standardCost([gpu])).toMatchObject({ cost: 100_000, source: "purchase", missing: [] });
    expect(standardCost([gpu, mem])).toMatchObject({ cost: 112_000, source: "provisional", missing: [] });
  });

  it("単価のない枠があれば原価を出さず、その枠を返す。枠がない機種も出さない", () => {
    expect(standardCost([gpu, mem, box])).toMatchObject({ cost: null, source: "missing", missing: ["CASE"] });
    expect(standardCost([])).toMatchObject({ cost: null, source: "missing" });
  });

  it("悪いほうの出し方を返す", () => {
    expect(worseSource("actual", "purchase")).toBe("purchase");
    expect(worseSource("provisional", "purchase")).toBe("provisional");
    expect(worseSource("missing", "actual")).toBe("missing");
  });
});

describe("粗利", () => {
  const base = { sales: 300_000, promotion: -2_000, refund: 0, amazonFees: -30_000, fbaFees: -6_000, other: 0 };

  it("粗利 = 売上 ＋ 割引・返金 ＋ 手数料 − 原価。1台あたりと粗利率も出す", () => {
    const r = profitRow({ ...base, units: 2, actualCosts: [], standard: { cost: 100_000, source: "purchase" } });
    expect(r).toEqual({
      units: 2,
      revenue: 298_000,
      fees: -36_000,
      cost: 200_000,
      costSource: "purchase",
      actualUnits: 0,
      gross: 62_000,
      perUnit: 31_000,
      marginPct: 20.7,
    });
  });

  it("記録が揃った個体は実際の原価、残りは見積もり。台数を超えた実際の原価は使わない", () => {
    const r = profitRow({ ...base, units: 2, actualCosts: [95_000, 100_000, 1], standard: { cost: 100_000, source: "provisional" } });
    expect(r).toMatchObject({ cost: 195_000, actualUnits: 2, costSource: "actual" });
    const r2 = profitRow({ ...base, units: 2, actualCosts: [95_000], standard: { cost: 100_000, source: "provisional" } });
    expect(r2).toMatchObject({ cost: 195_000, actualUnits: 1, costSource: "provisional", gross: 67_000 });
    const r3 = profitRow({ ...base, units: 2, actualCosts: [95_000], standard: { cost: 100_000, source: "purchase" } });
    expect(r3.costSource).toBe("purchase");
  });

  it("見積もりが出せない台があれば、原価と粗利を出さない（全部実際なら出す）", () => {
    expect(profitRow({ ...base, units: 2, actualCosts: [95_000], standard: { cost: null, source: "missing" } })).toMatchObject({
      cost: null,
      gross: null,
      perUnit: null,
      marginPct: null,
      costSource: "missing",
    });
    expect(profitRow({ ...base, units: 1, actualCosts: [95_000], standard: { cost: null, source: "missing" } })).toMatchObject({
      cost: 95_000,
      costSource: "actual",
    });
  });

  it("返金だけの月（台数0）は、原価0で手数料と返金を引く", () => {
    const r = profitRow({ ...base, sales: 0, promotion: 0, refund: -150_000, units: 0, actualCosts: [], standard: { cost: null, source: "missing" } });
    expect(r).toMatchObject({ units: 0, cost: 0, gross: -186_000, perUnit: null, marginPct: null, costSource: "actual" });
  });
});

describe("月", () => {
  it("日本時間の月の始まりと終わり", () => {
    expect(monthRange("2026-11")).toEqual({ start: new Date("2026-10-31T15:00:00Z"), end: new Date("2026-11-30T15:00:00Z") });
    expect(monthRange("2026-12")).toEqual({ start: new Date("2026-11-30T15:00:00Z"), end: new Date("2026-12-31T15:00:00Z") });
    expect(monthRange("2026-13")).toBeNull();
    expect(monthRange("2026/11")).toBeNull();
  });

  it("今月から新しい順に（日本時間。年をまたぐ）", () => {
    expect(recentMonths(new Date("2026-12-31T16:00:00Z"), 3)).toEqual(["2027-01", "2026-12", "2026-11"]);
    expect(recentMonths(new Date("2026-02-10T00:00:00Z"), 3)).toEqual(["2026-02", "2026-01", "2025-12"]);
  });
});
