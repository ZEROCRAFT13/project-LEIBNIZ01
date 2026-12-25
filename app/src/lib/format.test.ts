// 金額の表示。19か所に別々に書かれていたときの式を old に残し、まとめたあとも1文字も変わらないことを確かめる
import { describe, expect, it } from "vitest";
import { yen, yenMinus, yenText, yenTextMinus } from "@/lib/format";

const NUMBERS = [0, -0, 1, -1, 999, -999, 1000, -1000, 269280, -269280, 1234567890, -1234567890, 0.5, -0.5, 1234.5678, -1234.5678];

const old = {
  yen: (n: number) => `¥${n.toLocaleString("ja-JP")}`,
  money: (n: number) => (n === 0 ? "¥0" : `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`),
  text: (n: number) => `${n.toLocaleString("ja-JP")}円`,
  variance: (n: number) => `${n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("ja-JP")}円`,
  pricing: (n: number) => `${n < 0 ? "−" : ""}${Math.abs(Math.round(n)).toLocaleString("ja-JP")}円`,
};

describe("金額の表示", () => {
  it("まとめる前の式と、1文字も変わらない", () => {
    for (const n of NUMBERS) {
      expect(yen(n)).toBe(old.yen(n));
      expect(yenMinus(n)).toBe(old.money(n));
      expect(yenText(n)).toBe(old.text(n));
      expect(yenTextMinus(n)).toBe(old.variance(n));
      // 出品台帳の注意は、丸める前の値を渡していた。円の整数なら、丸めても丸めなくても同じ
      if (Number.isInteger(n)) expect(yenTextMinus(n)).toBe(old.pricing(n));
    }
  });

  it("書き方は4つ。マイナスの出し方がちがう", () => {
    expect([yen, yenMinus, yenText, yenTextMinus].map((f) => f(269280))).toEqual(["¥269,280", "¥269,280", "269,280円", "269,280円"]);
    expect([yen, yenMinus, yenText, yenTextMinus].map((f) => f(-1000))).toEqual(["¥-1,000", "−¥1,000", "-1,000円", "−1,000円"]);
  });

  it("空は、どれも「—」", () => {
    for (const f of [yen, yenMinus, yenText, yenTextMinus]) expect([f(null), f(undefined)]).toEqual(["—", "—"]);
  });
});
