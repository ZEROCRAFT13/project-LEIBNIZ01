// スペック指名の語句（追加設計書 8章）。部品名は作ったダミー
import { describe, expect, it } from "vitest";
import { specKeywords } from "@/lib/amazon-ads/spec-calc";

describe("スペック指名の語句", () => {
  it("GPU＋言葉、CPU＋言葉、GPU＋CPU を完全一致で作る。重なりは1つに、名前がなければ作らない", () => {
    const k = specKeywords([
      { cpu: "Ryzen 7 9700X", gpu: "RTX 5070" },
      { cpu: "Ryzen 7 9700X", gpu: "RTX 5070 Ti" },
      { cpu: null, gpu: null },
    ]);
    expect(k.map((x) => x.keyword)).toEqual([
      "RTX 5070 ゲーミングPC", "RTX 5070 デスクトップ", "RTX 5070 Ti ゲーミングPC", "RTX 5070 Ti デスクトップ",
      "Ryzen 7 9700X ゲーミングPC", "Ryzen 7 9700X デスクトップ", "RTX 5070 Ryzen 7 9700X", "RTX 5070 Ti Ryzen 7 9700X",
    ]);
    expect(k.every((x) => x.matchType === "EXACT" && x.bid === null)).toBe(true);
    expect(specKeywords([{ cpu: null, gpu: null }])).toEqual([]);
  });
  it("最初は30個まで", () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ cpu: `CPU${1000 + i}`, gpu: `GPU${2000 + i}` }));
    expect(specKeywords(many)).toHaveLength(30);
  });
});

import { minBudgetPerCampaign } from "@/lib/amazon-ads/spec-calc";
describe("本数の上限（1本に1日10クリックぶん）", () => {
  it("平均のクリック単価 × 10 を100円単位で切り上げ。クリックが50回より少なければ確かめない", () => {
    expect(minBudgetPerCampaign(1000, 80000)).toBe(800); // 80円 × 10
    expect(minBudgetPerCampaign(300, 25000)).toBe(900); // 83.3円 × 10 = 833 → 900
    expect(minBudgetPerCampaign(49, 5000)).toBeNull();
  });
});
