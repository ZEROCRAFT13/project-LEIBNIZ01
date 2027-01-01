// 広告の変更案の決まり（数字はすべてプログラムで計算する）
import { describe, expect, it } from "vitest";
import { budgetProposal, campaignUpdateBody, parseRatioPct, stockProposal, targetAcosPct, updateResult } from "@/lib/amazon-ads/proposal-calc";

const base = { dailyBudget: 1000, last7Costs: [950, 990, 1000, 300, 0, 920, 100], cost14: 12000, sales14: 120000, orders14: 5, targetPct: 21.8, breakevenPct: 27.3, canLower: true };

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

  it("ACOS が損益分岐を超える・売れていないときは2割下げる（100円単位で切り捨て、最低100円）。要るクリック数に届いていない（canLower なし）なら下げない", () => {
    expect(budgetProposal({ ...base, sales14: 30000 })!.proposed).toBe(800);
    const none = budgetProposal({ ...base, sales14: 0, orders14: 0, dailyBudget: 120 })!;
    expect(none.proposed).toBe(100);
    expect(none.reason).toContain("広告からの売上がありません");
    expect(budgetProposal({ ...base, sales14: 0, orders14: 0, canLower: false })).toBeNull();
    expect(budgetProposal({ ...base, sales14: 30000, canLower: false })).toBeNull();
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
    // 機種が多くても、理由は500文字に収まる。全部の機種は basis に残す
    const many = Array.from({ length: 50 }, (_, i) => ({ code: `LX-MEIR5F-5060TI8-32D51P4CM${i}`.slice(0, 30), sellable: 0 }));
    const p = stockProposal({ state: "ENABLED", skus: many, pausedByStockProposal: false })!;
    expect(p.reason.length).toBeLessThanOrEqual(500);
    expect(p.reason).toContain("ほか42機種");
    expect(String(p.basis.skus).split("・")).toHaveLength(50);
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

import { relevanceNegativeProposal } from "@/lib/amazon-ads/proposal-calc";
import { bidProposal, createdTargetId, createKeywordBody, harvestProposal, negativeProposal, normKeyword, targetBidBody } from "@/lib/amazon-ads/proposal-calc";

describe("入札の案（追加設計書 4章：要るクリック数・保留・1クリックの上限）", () => {
  const b = { bid: 80, clicks: 320, orders: 2, cost: 4000, sales: 10000, days: 40, need: 300, reached: true, targetPct: 21.8, label: "キーワード「x」", cap: null };
  it("要るクリック数に届いて ACOS が目標の1.1倍を超えたら、目標に合う入札まで下げる（一度に3割まで）", () => {
    expect(bidProposal(b)!.proposed).toBe(56); // 80×21.8/40=43.6 より 3割までの 56
    expect(bidProposal({ ...b, sales: 16000 })!.proposed).toBe(70); // ACOS 25% → 80×21.8/25=69.8
    expect(bidProposal({ ...b, sales: 18000 })).toBeNull(); // ACOS 22.2% は目標の1.1倍（24%）以内
    expect(bidProposal(b)!.reason).toContain("判定に使ったクリック 320回／要るクリック 300回、直近40日");
  });
  it("要るクリック数に届かない（保留）うちは下げない", () => {
    expect(bidProposal({ ...b, clicks: 10, reached: false })).toBeNull();
    expect(bidProposal({ ...b, clicks: 10, orders: 0, sales: 0, reached: false })).toBeNull(); // 成約率1%・10クリック・注文0件でも下げない
  });
  it("要るクリック数に届いて注文0件なら3割下げる（最低2円）", () => {
    const p = bidProposal({ ...b, orders: 0, sales: 0 })!;
    expect(p.proposed).toBe(56);
    expect(p.reason).toContain("注文がありません");
    expect(bidProposal({ ...b, bid: 2, orders: 0, sales: 0 })).toBeNull();
  });
  it("注文2件以上で ACOS が目標の7割より低ければ15%上げる。注文1件では上げない。1クリックの上限で止める", () => {
    expect(bidProposal({ ...b, clicks: 30, reached: false, cost: 1000, sales: 100000 })!.proposed).toBe(92);
    expect(bidProposal({ ...b, clicks: 30, reached: false, orders: 1, cost: 1000, sales: 100000 })).toBeNull();
    expect(bidProposal({ ...b, clicks: 30, reached: false, cost: 1000, sales: 100000, cap: 85 })!.proposed).toBe(85);
    expect(bidProposal({ ...b, clicks: 30, reached: false, cost: 1000, sales: 100000, cap: 80 })).toBeNull();
  });
  it("入札が1クリックの上限を超えていれば、保留のうちでも上限まで下げる", () => {
    const p = bidProposal({ ...b, clicks: 10, reached: false, orders: 0, sales: 0, cap: 60 })!;
    expect(p.proposed).toBe(60);
    expect(p.reason).toContain("1クリックの上限 60円 を超えています");
  });
});

describe("キーワードの追加・除外の案", () => {
  const t = { term: "ゲーミングpc 白", clicks: 20, orders: 3, cost: 2000, sales: 300000, days: 30, need: 300, reached: false, targetPct: 21.8 };
  it("注文2件以上・ACOS が目標以下なら、クリック単価の1.1倍の入札で完全一致を足す（1クリックの上限まで）", () => {
    expect(harvestProposal(t)).toMatchObject({ bid: 110 });
    expect(harvestProposal({ ...t, cap: 90 })).toMatchObject({ bid: 90 });
    expect(harvestProposal({ ...t, orders: 1 })).toBeNull();
    expect(harvestProposal({ ...t, sales: 5000 })).toBeNull();
    expect(harvestProposal({ ...t, term: "B0ABCDEFGH" })).toBeNull();
  });
  it("要るクリック数に届いて注文0件なら除外（実績）。届かなければ出さない。ASIN は除外の案にしない", () => {
    const n = { term: "中古 pc", clicks: 310, orders: 0, cost: 16000, sales: 0, days: 60, need: 300, reached: true, targetPct: 21.8 };
    expect(negativeProposal(n)?.reason).toContain("中古 pc");
    expect(negativeProposal(n)?.basis).toMatchObject({ basisKind: "実績", needClicks: 300 });
    expect(negativeProposal({ ...n, clicks: 12, reached: false })).toBeNull();
    expect(negativeProposal({ ...n, term: "b0abcdefgh" })).toBeNull();
  });
  it("キーワードの比べ方は全角・大文字・空白をそろえる", () => {
    expect(normKeyword("  ゲーミングＰＣ　 白 ")).toBe("ゲーミングpc 白");
  });
  it("送る中身：入札は v1 / SD、キーワードは完全一致（除外には入札を付けない）", () => {
    expect(targetBidBody("sp", "91301", 56)).toEqual({ targets: [{ targetId: "91301", bid: { bid: 56 } }] });
    expect(targetBidBody("sd", "92301", 21)).toEqual([{ targetId: 92301, bid: 21 }]);
    expect(createKeywordBody("sp", "91201", "中古 pc", true, null)).toEqual({
      targets: [{ adGroupId: "91201", adProduct: "SPONSORED_PRODUCTS", negative: true, state: "ENABLED", targetType: "KEYWORD", targetDetails: { keywordTarget: { keyword: "中古 pc", matchType: "EXACT" } } }],
    });
    expect((createKeywordBody("sb", "1", "x", false, 110) as { targets: { bid: unknown; adProduct: string }[] }).targets[0]).toMatchObject({ bid: { bid: 110 }, adProduct: "SPONSORED_BRANDS" });
    expect(createdTargetId({ success: [{ index: 0, target: { targetId: "91399" } }] })).toBe("91399");
    expect(createdTargetId({ success: [] })).toBeNull();
  });
});

describe("関連性での除外の案", () => {
  it("Claude の仕分けの理由を付け、種類は「関連性」", () => {
    const p = relevanceNegativeProposal("ps5 コントローラー", 4, "ゲーム機の周辺機器");
    expect(p.reason).toContain("ゲーム機の周辺機器");
    expect(p.basis).toMatchObject({ basisKind: "関連性", clicks: 4 });
  });
});
