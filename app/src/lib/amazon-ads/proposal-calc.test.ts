// 広告の変更案の決まり（数字はすべてプログラムで計算する）
import { describe, expect, it } from "vitest";
import { budgetProposal, campaignUpdateBody, parseRatioPct, stockProposal, targetAcosPct, updateResult } from "@/lib/amazon-ads/proposal-calc";

const base = { dailyBudget: 1000, last7Costs: [950, 990, 1000, 300, 0, 920, 100], cost14: 12000, sales14: 120000, orders14: 5, targetPct: 21.8, breakevenPct: 27.3 };

describe("目標の ACOS", () => {
  it("損益分岐 × 割合。損益分岐が分からなければ null。割合はおかしければ80%", () => {
    expect(targetAcosPct(27.3, 80)).toBe(21.8);
    expect(targetAcosPct(null, 80)).toBeNull();
    expect(parseRatioPct(70)).toBe(70);
    expect(parseRatioPct("abc")).toBe(80);
    expect(parseRatioPct(500)).toBe(80);
  });
});

describe("予算の案", () => {
  it("予算切れが3日以上・ACOS が目標以下・注文2件以上なら2割上げる（100円単位で切り上げ）", () => {
    const p = budgetProposal(base)!;
    expect(p.proposed).toBe(1200);
    expect(p.basis).toMatchObject({ cappedDays7: 4, acos14: 10 });
    expect(p.reason).toContain("1,000円 → 1,200円");
    expect(budgetProposal({ ...base, dailyBudget: 1050 })!.proposed).toBe(1300);
  });

  it("予算切れが2日まで・注文が1件・ACOS が目標を超えるときは上げない", () => {
    expect(budgetProposal({ ...base, last7Costs: [1000, 1000, 0, 0, 0, 0, 0] })).toBeNull();
    expect(budgetProposal({ ...base, orders14: 1 })).toBeNull();
    expect(budgetProposal({ ...base, sales14: 50000 })).toBeNull(); // ACOS 24% は目標 21.8% を超え、損益分岐 27.3% 以下
  });

  it("ACOS が損益分岐を超える・売れていないときは2割下げる（100円単位で切り捨て、最低100円）。広告費が3,000円未満なら何もしない", () => {
    expect(budgetProposal({ ...base, sales14: 30000 })!.proposed).toBe(800);
    const none = budgetProposal({ ...base, sales14: 0, orders14: 0, dailyBudget: 120 })!;
    expect(none.proposed).toBe(100);
    expect(none.reason).toContain("広告からの売上がありません");
    expect(budgetProposal({ ...base, sales14: 0, orders14: 0, cost14: 2999 })).toBeNull();
    expect(budgetProposal({ ...base, sales14: 0, orders14: 0, dailyBudget: 100 })).toBeNull(); // もう最低
    expect(budgetProposal({ ...base, dailyBudget: null })).toBeNull();
  });
});

describe("停止・再開の案", () => {
  it("配信中で在庫が全部0台なら止める。在庫切れで止めたものだけ、在庫が戻ったら再開。人が止めたものは再開しない", () => {
    expect(stockProposal({ state: "ENABLED", skus: [{ code: "A", sellable: 0 }, { code: "B", sellable: 0 }], pausedByStockProposal: false })?.kind).toBe("pause");
    expect(stockProposal({ state: "ENABLED", skus: [{ code: "A", sellable: 0 }, { code: "B", sellable: 2 }], pausedByStockProposal: false })).toBeNull();
    expect(stockProposal({ state: "paused", skus: [{ code: "A", sellable: 1 }], pausedByStockProposal: true })?.kind).toBe("resume");
    expect(stockProposal({ state: "PAUSED", skus: [{ code: "A", sellable: 1 }], pausedByStockProposal: false })).toBeNull();
    expect(stockProposal({ state: "ENABLED", skus: [], pausedByStockProposal: false })).toBeNull();
  });
});

describe("広告 API に送る中身と返事", () => {
  it("SP・SB は Ads API v1 の形、SD は従来の形", () => {
    expect(campaignUpdateBody("sp", "81001", { dailyBudget: 1200 })).toEqual({
      campaigns: [{ campaignId: "81001", budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: 1200 } } } }] }],
    });
    expect(campaignUpdateBody("sb", "1", { state: "PAUSED" })).toEqual({ campaigns: [{ campaignId: "1", state: "PAUSED" }] });
    expect(campaignUpdateBody("sd", "82001", { state: "ENABLED", dailyBudget: 1600 })).toEqual([{ campaignId: 82001, budget: 1600, state: "enabled" }]);
  });

  it("成功・失敗を読み分ける", () => {
    expect(updateResult("sp", { success: [{ index: 0, campaign: {} }], error: [] })).toEqual({ ok: true });
    expect(updateResult("sp", { success: [], error: [{ index: 0, errors: [{ code: "BAD_REQUEST", message: "budget too low" }] }] })).toEqual({ ok: false, error: "budget too low" });
    expect(updateResult("sd", [{ code: "SUCCESS", campaignId: 1 }])).toEqual({ ok: true });
    expect(updateResult("sd", [{ code: "INVALID_ARGUMENT", description: "bad budget" }])).toEqual({ ok: false, error: "bad budget" });
    expect(updateResult("sd", null)).toMatchObject({ ok: false });
  });
});
