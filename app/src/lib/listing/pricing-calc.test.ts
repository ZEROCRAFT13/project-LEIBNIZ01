// 見込み原価と売価の計算（DB なし。数字はすべて作ったダミー。期待値は手で計算したもの）
import { describe, expect, it } from "vitest";
import { childCost, costFactor, evalPrice, invertIssues, marginOptions, parseSettingsInput, priceIssues, roundPrice, suggestPrice, type PricingSettings } from "./pricing-calc";

const st: PricingSettings = {
  taxMode: "ex",
  costIn: "ex",
  taxRate: 10,
  feeRate: 8,
  feeTax: true,
  targetMargin: 10,
  minMargin: 5,
  roundUnit: 1000,
  roundEnding: 800,
  jumpPct: 30,
  costLines: [
    { name: "組立・検品", type: "fixed", value: 3000, notax: false },
    { name: "梱包材", type: "fixed", value: 800, notax: false },
    { name: "送料", type: "fixed", value: 2800, notax: false },
    { name: "広告費", type: "pct", value: 3, notax: false },
    { name: "返品の引当", type: "pct", value: 1, notax: false },
  ],
};

describe("売価の計算（課税事業者・税抜で入力）", () => {
  it("利益・利益率・損益分岐", () => {
    // 売上 224,800 / 1.1 = 204,363.6、手数料 17,984、% のコスト 8,992、原価 150,000 + 6,600
    const e = evalPrice(st, 150000, 224800);
    expect(e).toMatchObject({ base: 150000, cost: 156600, revenue: 204364, fee: 17984, pctCost: 8992, profit: 20788 });
    expect(e.margin!).toBeCloseTo(0.10172, 4);
    // 156,600 / (1/1.1 − 0.08 − 0.04) = 198,456.3 → 切り上げ
    expect(e.breakEven).toBe(198457);
    expect(evalPrice(st, 150000, null)).toMatchObject({ price: null, profit: null, margin: null });
  });
  it("目標の利益率から売価を出し、端数をそろえる", () => {
    // 156,600 / (0.90909 × 0.9 − 0.12) = 224,296.9 → 末尾 800 で 224,800
    expect(suggestPrice(st, 150000)).toBe(224800);
    expect(suggestPrice(st, 150000, 0)).toBe(198800);
    expect(suggestPrice(st, 150000, 95)).toBeNull(); // 手数料などで届かない
    expect(roundPrice(219800, 1000, 800)).toBe(219800);
    expect(roundPrice(219801, 1000, 800)).toBe(220800);
    expect(roundPrice(1234.2, 1, 0)).toBe(1235);
    expect(roundPrice(1201, 100, 0)).toBe(1300);
  });
  it("税込で入力した単価は税抜に直す。免税事業者は税込のまま", () => {
    expect(costFactor({ ...st, costIn: "in" })).toBeCloseTo(1 / 1.1, 10);
    expect(evalPrice({ ...st, costIn: "in" }, 165000, null)).toMatchObject({ base: 150000, cost: 156000 }); // 6,600 も税抜に → 6,000
    const free = { ...st, taxMode: "in" as const, costIn: "in" as const };
    // 免税：売上 224,800、手数料 8% × 1.1 = 19,782.4、% のコスト 8,992、原価 156,600
    expect(evalPrice(free, 150000, 224800)).toMatchObject({ revenue: 224800, fee: 19782, profit: 39426 });
  });
});

describe("見込み原価の内訳と注意", () => {
  it("単価 × 数、ルールの加算。単価のない部品は知らせる", () => {
    const c = childCost(
      [
        { label: "CPU", name: "Ryzen 7 5700X", qty: 1, estCost: 21000 },
        { label: "メモリ", name: "DDR4 16GB", qty: 2, estCost: 6500 },
        { label: "OS", name: "Windows 11 Home", qty: 1, estCost: null },
      ],
      [{ label: "大型クーラー", amount: 2500 }, { label: "シリーズの加算", amount: 0 }],
    );
    expect(c.base).toBe(21000 + 13000 + 2500);
    expect(c.missing).toEqual(["Windows 11 Home"]);
    expect(c.lines).toHaveLength(4);
  });
  it("赤字・利益率の下限・急な値動き（確認した売価なら止めない）", () => {
    const at = (price: number, extra = {}) => priceIssues(st, { missing: [], price, ev: evalPrice(st, 150000, price), prev: null, ackLoss: null, ackJump: null, ...extra });
    expect(at(190000).map((i) => i.code)).toEqual(["loss"]);
    expect(at(190000)[0].message).toBe("赤字：利益 −6,673円（損益分岐 198,457円）");
    expect(at(190000, { ackLoss: 190000 })).toEqual([]);
    expect(at(205800).map((i) => i.code)).toEqual(["lowmargin"]);
    expect(at(224800)).toEqual([]);
    expect(at(224800, { prev: 22480 }).map((i) => i.message)).toEqual(["前回 22,480円 から +900% 変わっている"]);
    expect(at(224800, { prev: 22480, ackJump: 224800 })).toEqual([]);
    expect(priceIssues(st, { missing: ["OS"], price: null, ev: evalPrice(st, 0, null), prev: null, ackLoss: null, ackJump: null }).map((i) => i.code)).toEqual(["cost", "noprice"]);
  });
  it("1項目だけ上位なのに安い構成", () => {
    const axes = [
      { id: 1, name: "グラボ" },
      { id: 2, name: "SSD" },
    ];
    const m = invertIssues(axes, [
      { key: "a", sel: { 1: 60, 2: 1 }, base: 150000, price: 224800, sku: "A" },
      { key: "b", sel: { 1: 70, 2: 1 }, base: 190000, price: 219800, sku: "B" },
      { key: "c", sel: { 1: 70, 2: 2 }, base: 200000, price: 289800, sku: "C" },
    ]);
    expect([...m.keys()]).toEqual(["b"]);
    expect(m.get("b")![0].message).toBe("グラボが上位（原価 +40,000円）なのに A より安い");
  });
});

describe("設定の入力", () => {
  const ok = { taxMode: "ex", costIn: "in", taxRate: 10, feeRate: 8, feeTax: true, targetMargin: 12.5, minMargin: 5, roundUnit: 1000, roundEnding: 800, jumpPct: 30, costLines: [{ name: "送料", type: "fixed", value: 2800 }, { name: "", type: "fixed", value: 0 }, { name: "広告費", type: "pct", value: 3.25 }] };
  it("正しい値はそのまま。空の行は捨てる", () => {
    const r = parseSettingsInput(ok);
    expect(r).toMatchObject({ ok: true, value: { costIn: "in", targetMargin: 12.5, costLines: [{ name: "送料", type: "fixed", value: 2800, notax: false }, { name: "広告費", type: "pct", value: 3.25, notax: false }] } });
  });
  it("おかしな値は止める", () => {
    expect(parseSettingsInput({ ...ok, feeRate: 80 })).toMatchObject({ ok: false, message: expect.stringContaining("販売手数料") });
    expect(parseSettingsInput({ ...ok, roundEnding: 1000 })).toMatchObject({ ok: false });
    expect(parseSettingsInput({ ...ok, costLines: [{ name: "送料", type: "fixed", value: 12.5 }] })).toMatchObject({ ok: false, message: expect.stringContaining("整数") });
    expect(parseSettingsInput({ ...ok, costLines: [{ name: "", type: "fixed", value: 100 }] })).toMatchObject({ ok: false });
    expect(parseSettingsInput(null)).toMatchObject({ ok: false });
  });
});

describe("利益率ごとの売価（5%刻み）", () => {
  it("5〜30% の売価と利益。売価は端数ルールで切り上げるので、利益率は選んだ率以上", () => {
    const opts = marginOptions(st, 120000);
    expect(opts.map((o) => o.pct)).toEqual([5, 10, 15, 20, 25, 30]);
    for (const o of opts) {
      expect(o.price).toBe(suggestPrice(st, 120000, o.pct));
      const ev = evalPrice(st, 120000, o.price!);
      expect(o.profit).toBe(ev.profit);
      expect(ev.margin! * 100).toBeGreaterThanOrEqual(o.pct - 1e-9);
    }
    expect(opts[0].price!).toBeLessThan(opts[5].price!);
  });
});
