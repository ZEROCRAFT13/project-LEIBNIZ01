import { describe, expect, it } from "vitest";
import { extensionLabel, parseExtension, splitExtension } from "./warranty-calc";

describe("登録で延びる保証の長さ", () => {
  it("DB の形を、画面の言葉と入力欄の値にする", () => {
    expect(extensionLabel("180 days")).toBe("180日");
    expect(extensionLabel("12 months")).toBe("12か月");
    expect(extensionLabel(null)).toBeNull();
    expect(splitExtension("12 months")).toEqual({ n: 12, unit: "months" });
    expect(splitExtension("1 year")).toBeNull();
  });
  it("入力を DB の形にする。全角も読み、空は「標準を使う」", () => {
    expect(parseExtension("180", "days")).toEqual({ ok: true, value: "180 days" });
    expect(parseExtension(" １２ ", "months")).toEqual({ ok: true, value: "12 months" });
    expect(parseExtension("0", "days")).toEqual({ ok: true, value: "0 days" });
    expect(parseExtension("", "days")).toEqual({ ok: true, value: null });
  });
  it("おかしな数・単位は止める", () => {
    for (const [n, u] of [["-1", "days"], ["1.5", "days"], ["3651", "days"], ["121", "months"], ["12", "years"], ["１年", "months"]]) {
      expect(parseExtension(n, u).ok, `${n} ${u}`).toBe(false);
    }
  });
});
