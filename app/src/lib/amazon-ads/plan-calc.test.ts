// 新しい広告の設定を Claude に考えてもらうときの決め方（DB・通信なし。キーワード・数字は作ったダミー）
import { describe, expect, it } from "vitest";
import { maxCpc, parsePlanAnswer, planInputJson, planNames, planNumbers, PLAN_PROMPT, splitBudget, splitBudgetBy, spread, type PlanInput } from "./plan-calc";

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
    expect(planNames("RTX5070 白", "2026-12")).toEqual({ auto: "RTX5070 白 SPオート 2026-12", manual: "RTX5070 白 SPマニュアル 2026-12", product: "RTX5070 白 SP商品 2026-12" });
  });
});

describe("まとめて作る種類（商品ターゲティングを含む）", () => {
  it("予算を割合で分ける：100円単位、どれも100円以上、端数は割合のいちばん大きい種類へ。合計は超えない", () => {
    expect(splitBudgetBy(1500, { auto: 3, manual: 5, product: 2 })).toEqual({ manual: 800, auto: 400, product: 300 });
    expect(splitBudgetBy(1000, { auto: 30, manual: 50, product: 20 })).toEqual({ manual: 500, auto: 300, product: 200 });
    expect(splitBudgetBy(300, { auto: 1, manual: 8, product: 1 })).toEqual({ manual: 100, auto: 100, product: 100 });
    expect(splitBudgetBy(250, { auto: 1, manual: 8, product: 1 })).toBeNull(); // 3つとも100円にできない
    expect(splitBudgetBy(500, { product: 1 })).toEqual({ product: 500 });
    expect(splitBudgetBy(1000, {})).toBeNull();
    expect(splitBudgetBy(1000, { auto: 0, manual: 0 })).toBeNull();
    expect(splitBudgetBy(1000, { auto: 1.5 })).toBeNull();
    expect(splitBudgetBy(999.5, { auto: 1 })).toBeNull();
    for (const total of [300, 700, 1234, 1500, 9999]) {
      const r = splitBudgetBy(total, { auto: 3, manual: 5, product: 2 })!;
      expect(r.auto! + r.manual! + r.product!).toBeLessThanOrEqual(total);
      expect(Object.values(r).every((v) => v! >= 100 && v! % 100 === 0)).toBe(true);
    }
  });

  it("答え：キーワードはマニュアルのときだけ要る。狙う先は候補の中からだけ（数の上限つき）", () => {
    const p: PlanInput = {
      ...input,
      kinds: ["auto", "product"],
      categories: [{ id: "1", name: "a", path: "/a" }],
      competitors: Array.from({ length: 20 }, (_, i) => ({ asin: `B0ZZCOMP${String(i).padStart(2, "0")}`, title: "t", brand: "b" })),
      ownModels: [{ asin: "B0ZZOWN001", sku: "ZB-1", name: "n" }],
    };
    const a = parsePlanAnswer(
      { label: "x", keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT" }], categories: ["1", "2", 1], competitors: [...p.competitors!.map((c) => c.asin.toLowerCase()), "B0FAKE0000"], own: ["B0ZZOWN001", "B0ZZOWN002"], note: "" },
      p,
    )!;
    expect(a.keywords).toEqual([]); // マニュアルを作らないので読まない
    expect(a.categories).toEqual(["1"]);
    expect(a.competitors).toHaveLength(15);
    expect(a.own).toEqual(["B0ZZOWN001"]);
    expect(parsePlanAnswer({ label: "x", keywords: [] }, { ...input, kinds: ["auto"] })).toMatchObject({ label: "x", keywords: [], categories: [] });
    expect(parsePlanAnswer({ label: "x", keywords: [] }, { ...input, kinds: ["manual"] })).toBeNull();
    // 候補は商品ターゲティングのときだけ Claude に渡す
    expect(JSON.parse(planInputJson(p)).competitorCandidates).toHaveLength(20);
    expect(JSON.parse(planInputJson({ ...p, kinds: ["auto"] })).competitorCandidates).toBeUndefined();
    expect(PLAN_PROMPT.version).toBe(2);
  });
});


it("出品が多いときは、Claude に渡す分を等間隔で選ぶ", () => {
  expect(spread([1, 2, 3], 3)).toEqual([1, 2, 3]);
  expect(spread([0, 1, 2, 3, 4, 5, 6, 7], 4)).toEqual([0, 2, 4, 6]);
});
