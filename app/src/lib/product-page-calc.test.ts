import { describe, expect, it } from "vitest";
import { daysLeft, groupParts, groupPartsWithSerials, parseProductSerial, serialFromHash, warrantyView } from "./product-page-calc";

describe("お客様のページの計算", () => {
  it("製品シリアルは、区切り・小文字・全角を許し、使わない文字と長さちがいは止める", () => {
    expect(parseProductSerial("7KQ2-M9XH-4RTA")).toBe("7KQ2M9XH4RTA");
    expect(parseProductSerial(" ７ｋｑ２ m9xh 4rta ")).toBe("7KQ2M9XH4RTA");
    for (const bad of ["", "7KQ2M9XH4RT", "7KQ2M9XH4RTAA", "0KQ2M9XH4RTA", "IKQ2M9XH4RTA", "'; DROP TABLE", null, 12]) expect(parseProductSerial(bad), String(bad)).toBeNull();
    expect(serialFromHash("#k=7KQ2M9XH4RTA")).toBe("7KQ2M9XH4RTA");
    expect(serialFromHash("")).toBeNull();
  });
  it("残り日数：当日は0でまだ保証の中、翌日から保証切れ。うるう日もまたぐ", () => {
    expect(daysLeft("2028-03-01", "2028-02-28")).toBe(2);
    expect(warrantyView("2027-01-10", false, "2027-01-10")).toEqual({ state: "active", end: "2027-01-10", daysLeft: 0 });
    expect(warrantyView("2027-01-10", false, "2027-01-11")).toEqual({ state: "expired", end: "2027-01-10" });
  });
  it("期限が分からないとき、FBA と出荷前を分ける", () => {
    expect(warrantyView(null, true, "2027-01-11")).toEqual({ state: "needs_order" });
    expect(warrantyView(null, false, "2027-01-11")).toEqual({ state: "before_shipping" });
  });
  it("同じ部品は1行にまとめる", () => {
    const m = { category: "memory", maker: "K", name: "16GB", modelNo: "A" };
    expect(groupParts([m, { ...m, category: "ssd", modelNo: "S" }, m])).toEqual([
      { ...m, qty: 2 },
      { ...m, category: "ssd", modelNo: "S", qty: 1 },
    ]);
  });
  it("検査成績書の部品：同じ部品のシリアルを並べ、シリアルのない部品と OS（プロダクトキーのことがある）は空", () => {
    const p = { category: "memory", maker: "M", name: "DDR5", modelNo: "D5" };
    const rows = [{ ...p, serial: "M1" }, { ...p, category: "case", serial: null }, { ...p, serial: "M2" }, { ...p, category: "os", serial: "KEY" }];
    expect(groupPartsWithSerials(rows).map((x) => [x.category, x.qty, x.serials])).toEqual([["memory", 2, ["M1", "M2"]], ["case", 1, []], ["os", 1, []]]);
  });
});
