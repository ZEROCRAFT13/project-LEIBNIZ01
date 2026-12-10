// 売上サマリーの計算（DB を使わない。数字は作り物）
import { describe, expect, it } from "vitest";
import { businessMonth, changePct, expenseExclTax, summarizeMonth, type ExpenseItem, type MonthInput, type SumsInput } from "@/lib/sales-summary-calc";

const sums = (s: Partial<SumsInput>): SumsInput => ({ sales: 0, promotion: 0, refund: 0, amazonFees: 0, fbaFees: 0, ads: 0, other: 0, ...s });

// 機種A：2台、売上 300,000、割引 −10,000、手数料 −30,000（うち出品の広告費 −5,000）、原価 200,000 → 粗利 60,000（広告費の後）
const rowA = {
  sums: sums({ sales: 300000, promotion: -10000, amazonFees: -20000, fbaFees: -5000, ads: -5000 }),
  row: { units: 2, revenue: 290000, fees: -30000, cost: 200000, gross: 60000 },
};
// 機種B：1台、売上 120,000、手数料 −12,000、原価を出せない
const rowB = {
  sums: sums({ sales: 120000, amazonFees: -12000 }),
  row: { units: 1, revenue: 120000, fees: -12000, cost: null, gross: null },
};

describe("月の売上サマリー", () => {
  it("粗利（広告費の前）− 広告費 − その他の費用 = 貢献利益。原価のない機種は粗利から外し、売上を別に出す", () => {
    const m: MonthInput = {
      month: "2026-11",
      rows: [rowA, rowB],
      unallocated: sums({ ads: -20000, fbaFees: -3000, other: -4900 }),
    };
    const s = summarizeMonth(m);
    expect(s).toEqual({
      month: "2026-11",
      units: 3,
      revenue: 410000,
      missingRevenue: 120000,
      missingUnits: 1,
      fees: 25000,
      cost: 200000,
      gross: 65000,
      ads: 25000,
      otherCosts: 7900,
      contribution: 32100,
      marginPct: 22.4, // 65,000 ÷ 290,000
      tacosPct: 6.1, // 25,000 ÷ 410,000
      byKind: expect.any(Object),
      hasData: true,
    });
    // 内訳が合う：売上 − 原価のない機種の売上 − 手数料 − 原価 = 粗利
    expect(s.revenue - s.missingRevenue - s.fees - s.cost).toBe(s.gross);
  });

  it("原価がそろっていれば、貢献利益は機種ごとの粗利の合計 ＋ 機種にひもづかない取引の合計と同じ", () => {
    const u = sums({ ads: -20000, amazonFees: -4900, refund: -1000 });
    const s = summarizeMonth({ month: "2026-10", rows: [rowA], unallocated: u });
    const uTotal = Object.values(u).reduce((a, b) => a + b, 0);
    expect(s.contribution).toBe(rowA.row.gross + uTotal);
    expect(s.revenue).toBe(289000);
  });

  it("PC と部品の出品と、機種に登録していない出品を分ける。PC の平均単価に部品が混ざらない", () => {
    // 部品の出品：ファン3個セット 10個、売上 30,000、手数料 −4,500、原価 15,000 → 粗利 10,500
    const kit = {
      kind: "parts" as const,
      sums: sums({ sales: 30000, amazonFees: -4500 }),
      row: { units: 10, revenue: 30000, fees: -4500, cost: 15000, gross: 10500 },
    };
    const s = summarizeMonth({
      month: "2026-11",
      rows: [{ ...rowA, kind: "pc" }, { ...rowB, kind: "pc" }, kit, { ...rowB, kind: null }],
      unallocated: sums({}),
    });
    expect(s.byKind.pc).toEqual({
      units: 3,
      revenue: 410000,
      avgPrice: 136667, // 410,000 ÷ 3
      gross: 65000, // 290,000 − 25,000（広告費を除く手数料）− 200,000
      marginPct: 22.4,
      missingUnits: 1,
      missingRevenue: 120000,
    });
    expect(s.byKind.parts).toEqual({ units: 10, revenue: 30000, avgPrice: 3000, gross: 10500, marginPct: 35, missingUnits: 0, missingRevenue: 0 });
    expect(s.byKind.unregistered).toMatchObject({ units: 1, revenue: 120000, missingUnits: 1 });
    // 全体の台数・売上・粗利は、種類ごとの合計と同じ
    expect(s.units).toBe(s.byKind.pc.units + s.byKind.parts.units + s.byKind.unregistered.units);
    expect(s.revenue).toBe(s.byKind.pc.revenue + s.byKind.parts.revenue + s.byKind.unregistered.revenue);
    expect(s.gross).toBe(s.byKind.pc.gross + s.byKind.parts.gross + s.byKind.unregistered.gross);
    // 混ぜた平均単価（同じ月の全部）は、PC だけの平均よりずっと低い
    expect(Math.round(s.revenue / s.units)).toBeLessThan(s.byKind.pc.avgPrice! / 2);
  });

  it("取引のない月は hasData = false、率は出さない", () => {
    const s = summarizeMonth({ month: "2026-01", rows: [], unallocated: sums({}) });
    expect(s).toMatchObject({ hasData: false, units: 0, revenue: 0, contribution: 0, marginPct: null, tacosPct: null });
  });

  it("前の月からの増減。前の月が0以下なら出さない", () => {
    expect(changePct(110, 100)).toBe(10);
    expect(changePct(2, 3)).toBe(-33.3);
    expect(changePct(5, 0)).toBeNull();
    expect(changePct(5, -10)).toBeNull();
  });
});

describe("事業全体（管理会計）", () => {
  const items: ExpenseItem[] = [
    { month: "2026-11", categoryId: 1, category: "通信費", sortOrder: 10, taxable: true, amount: 1360 },
    { month: "2026-11", categoryId: 1, category: "通信費", sortOrder: 10, taxable: true, amount: 1100 },
    { month: "2026-11", categoryId: 2, category: "外注費", sortOrder: 20, taxable: false, amount: 50000 },
    { month: "2026-10", categoryId: 2, category: "外注費", sortOrder: 20, taxable: false, amount: 99999 },
  ];

  it("経費を区分ごとに税抜にして足し（1件ずつ10/11、四捨五入）、貢献利益から引く。ほかの月は入れない", () => {
    expect(businessMonth({ month: "2026-11", contribution: 100000 }, items)).toEqual({
      month: "2026-11",
      partSales: { revenue: 0, cost: 0, profit: 0 },
      expenses: [
        { categoryId: 1, category: "通信費", amount: 2236, paid: 2460 }, // 1,236 ＋ 1,000
        { categoryId: 2, category: "外注費", amount: 50000, paid: 50000 },
      ],
      expenseTotal: 52236,
      businessProfit: 47764,
    });
  });

  it("経費のない月は、事業全体の利益 = 貢献利益", () => {
    expect(businessMonth({ month: "2026-09", contribution: -5000 }, items)).toEqual({
      month: "2026-09",
      partSales: { revenue: 0, cost: 0, profit: 0 },
      expenses: [],
      expenseTotal: 0,
      businessProfit: -5000,
    });
    expect(expenseExclTax(1, true)).toBe(1);
    expect(expenseExclTax(11, true)).toBe(10);
  });

  it("部品の販売（取引先へ）の差（売上 − 原価）を足す。ほかの月の販売は入れない", () => {
    const b = businessMonth({ month: "2026-11", contribution: 100000 }, items, [
      { month: "2026-11", revenue: 57513, cost: 57073 },
      { month: "2026-11", revenue: 10000, cost: 10000 },
      { month: "2026-10", revenue: 99999, cost: 0 },
    ]);
    expect(b.partSales).toEqual({ revenue: 67513, cost: 67073, profit: 440 });
    expect(b.businessProfit).toBe(100000 + 440 - 52236);
  });
});
