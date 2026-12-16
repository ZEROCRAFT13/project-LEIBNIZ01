// 新しい広告の設定を Claude に考えてもらうときの決め方（DB・通信なし。キーワード・数字は作ったダミー）
import { describe, expect, it } from "vitest";
import { maxCpc, parsePlanAnswer, planInputJson, planNames, planNumbers, PLAN_PROMPT, splitBudget, type PlanInput } from "./plan-calc";

const input: PlanInput = {
  products: [{ sku: "ZB-G5070-R7", name: "ゲーミングPC RTX 5070", asin: "B0ZBDUMMY2", fulfillment: "fba" }],
  amazonKeywords: [
    { keyword: "ゲーミングpc", bids: { EXACT: 80, PHRASE: 70, BROAD: 60 } },
    { keyword: "rtx5070 pc", bids: { EXACT: 50 } },
    { keyword: "ゲーミングパソコン", bids: { EXACT: 120 } },
  ],
  provenSearchTerms: [{ term: "ゲーミングpc rtx", orders: 3, clicks: 40 }],
  targetAcosPct: 12,
};

describe("Claude の答え", () => {
  it("形の合うキーワードだけ。重なりは1つ。出どころはプログラムが付け直す。自分の案は5個まで", () => {
    const a = parsePlanAnswer(
      {
        label: "  RTX5070 白ケースのゲーミングPCシリーズ  ",
        keywords: [
          { keyword: "ゲーミングpc", matchType: "exact", source: "idea" },
          { keyword: "ゲーミングPC", matchType: "BROAD" },
          { keyword: "ゲーミングpc rtx", matchType: "PHRASE" },
          { keyword: "x", matchType: "WRONG" },
          ...Array.from({ length: 7 }, (_, i) => ({ keyword: `案${i}`, matchType: "BROAD" })),
        ],
        note: "考えです。",
      },
      input,
    );
    expect(a?.label).toBe("RTX5070 白ケースのゲーミングPC"); // 20字まで
    expect(a?.keywords).toEqual([
      { keyword: "ゲーミングpc", matchType: "EXACT", source: "amazon" },
      { keyword: "ゲーミングpc rtx", matchType: "PHRASE", source: "proven" },
      ...Array.from({ length: 5 }, (_, i) => ({ keyword: `案${i}`, matchType: "BROAD", source: "idea" })),
    ]);
    expect(parsePlanAnswer({ label: "", keywords: [] }, input)).toBeNull();
    expect(parsePlanAnswer({ label: "x", keywords: [{ keyword: "a", matchType: "NONE" }] }, input)).toBeNull();
  });
  it("Claude に渡すのはキーワードの言葉だけ（おすすめ入札の数字は渡さない）", () => {
    const j = JSON.parse(planInputJson(input));
    expect(j.amazonKeywords).toEqual([{ keyword: "ゲーミングpc" }, { keyword: "rtx5070 pc" }, { keyword: "ゲーミングパソコン" }]);
    expect(PLAN_PROMPT.body).toContain("金額・入札額・予算額・数字の目標を提案しない");
  });
});

describe("数字（プログラムで計算する）", () => {
  it("1クリックの上限：平均の注文額 × 注文率 × 目標の ACOS。実績が少なければ上限なし", () => {
    // 平均の注文額 150,000円 × 注文率 2% × 12% = 360円
    expect(maxCpc({ clicks: 500, orders: 10, sales: 1_500_000 }, 12)).toBe(360);
    expect(maxCpc({ clicks: 30, orders: 10, sales: 1_500_000 }, 12)).toBeNull();
    expect(maxCpc({ clicks: 500, orders: 10, sales: 1_500_000 }, null)).toBeNull();
  });
  it("入札はおすすめ入札（一致の種類ごと）を上限まで。基本の入札は完全一致の真ん中", () => {
    const kws = [
      { keyword: "ゲーミングpc", matchType: "PHRASE" as const, source: "amazon" as const },
      { keyword: "rtx5070 pc", matchType: "EXACT" as const, source: "amazon" as const },
      { keyword: "ゲーミングパソコン", matchType: "EXACT" as const, source: "amazon" as const },
      { keyword: "白いpc", matchType: "BROAD" as const, source: "idea" as const },
    ];
    expect(planNumbers(kws, input.amazonKeywords, null)).toEqual({
      defaultBid: 80, // 完全一致のおすすめ 80・50・120 の真ん中
      keywords: [
        { keyword: "ゲーミングpc", matchType: "PHRASE", bid: 70 },
        { keyword: "rtx5070 pc", matchType: "EXACT", bid: 50 },
        { keyword: "ゲーミングパソコン", matchType: "EXACT", bid: 120 },
        { keyword: "白いpc", matchType: "BROAD", bid: null },
      ],
    });
    const capped = planNumbers(kws, input.amazonKeywords, 60);
    expect(capped.defaultBid).toBe(60);
    expect(capped.keywords.map((k) => k.bid)).toEqual([60, 50, 60, null]);
    expect(planNumbers([{ keyword: "白いpc", matchType: "BROAD", source: "idea" }], [], null)).toMatchObject({ defaultBid: 50 });
  });
  it("2つ合わせた予算を、マニュアル6割・オート4割に分ける（100円単位。合計は超えない）", () => {
    expect(splitBudget(1500)).toEqual({ manual: 900, auto: 600 });
    expect(splitBudget(3000)).toEqual({ manual: 1800, auto: 1200 });
    expect(splitBudget(250)).toEqual({ manual: 100, auto: 100 });
    expect(splitBudget(150)).toBeNull();
    expect(splitBudget(1234.5)).toBeNull();
  });
  it("キャンペーン名", () => {
    expect(planNames("RTX5070 白", "2026-12")).toEqual({ auto: "RTX5070 白 SPオート 2026-12", manual: "RTX5070 白 SPマニュアル 2026-12" });
  });
});
