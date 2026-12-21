// 出品台帳をアプリで直すときの計算（DB なし。値はすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { cleanName, comboSig, combos, newKey, parseRule, yenOrNull } from "./edit-calc";

describe("出品台帳の編集の計算", () => {
  it("key は英数字で40文字まで。時刻と乱数でちがう", () => {
    const a = newKey("c", 1_700_000_000_000, 0.1);
    expect(a).toMatch(/^c[a-z0-9]+$/);
    expect(a.length).toBeLessThanOrEqual(40);
    expect(newKey("c", 1_700_000_000_000, 0.2)).not.toBe(a);
  });
  it("組み合わせの印は項目の順に関係ない。すべての組み合わせを作り、多すぎたら止める", () => {
    expect(comboSig([{ axisId: 2, partId: 9 }, { axisId: 1, partId: 5 }])).toBe(comboSig([{ axisId: 1, partId: 5 }, { axisId: 2, partId: 9 }]));
    const all = combos([{ axisId: 1, partIds: [10, 11] }, { axisId: 2, partIds: [20, 21, 21] }])!;
    expect(all).toHaveLength(4);
    expect(all[0]).toEqual([{ axisId: 1, partId: 10 }, { axisId: 2, partId: 20 }]);
    expect(combos([{ axisId: 1, partIds: [1] }, { axisId: 2, partIds: [] }])).toEqual([]);
    expect(combos([{ axisId: 1, partIds: Array.from({ length: 30 }, (_, i) => i) }, { axisId: 2, partIds: Array.from({ length: 30 }, (_, i) => i) }], 500)).toBeNull();
  });
  it("名前と円の整数", () => {
    expect(cleanName("  ＲＴＸ   5070 ")).toBe("RTX 5070");
    expect(cleanName("")).toBeNull();
    expect(cleanName("a".repeat(101))).toBeNull();
    expect(yenOrNull("1,500円", 0, 10000)).toBe(1500);
    expect(yenOrNull("", 0, 10)).toBeNull();
    expect(yenOrNull("-5", 0, 10)).toBe("bad");
    expect(yenOrNull("1.5", 0, 10)).toBe("bad");
  });
  it("ルール：条件の部品は項目の種類と同じ。種類ごとに要るものを確かめる", () => {
    const ctx = {
      axes: [{ key: "aG", categoryKey: "gpu" }, { key: "aP", categoryKey: "cpu" }],
      partCat: new Map([["g70", "gpu"], ["c57", "cpu"], ["psu8", "psu"]]),
      slots: new Map([["psu", "psu"]]),
      maxQty: () => 1,
    };
    expect(parseRule({ type: "exclude", conds: [{ axis: "aG", parts: ["g70"] }] }, ctx, "r1")).toEqual({ ok: true, rule: { key: "r1", conds: [{ axis: "aG", parts: ["g70"] }], type: "exclude", slot: null, part: null, qty: null, label: "", amount: 0 } });
    expect(parseRule({ type: "exclude", conds: [{ axis: "aG", parts: ["c57"] }] }, ctx, "r1")).toMatchObject({ ok: false });
    expect(parseRule({ type: "exclude", conds: [] }, ctx, "r1")).toMatchObject({ ok: false });
    expect(parseRule({ type: "cost", conds: [{ axis: "aG", parts: ["g70"] }], amount: "2,500", label: "補助電源" }, ctx, "r2")).toMatchObject({ ok: true, rule: { type: "cost", amount: 2500, label: "補助電源" } });
    expect(parseRule({ type: "cost", conds: [{ axis: "aG", parts: ["g70"] }], amount: "" }, ctx, "r2")).toMatchObject({ ok: false });
    expect(parseRule({ type: "slot", conds: [{ axis: "aG", parts: ["g70"] }], slot: "psu", part: "psu8", qty: 1 }, ctx, "r3")).toMatchObject({ ok: true, rule: { slot: "psu", part: "psu8", qty: 1 } });
    expect(parseRule({ type: "slot", conds: [{ axis: "aG", parts: ["g70"] }], slot: "psu", part: "g70", qty: 1 }, ctx, "r3")).toMatchObject({ ok: false });
    expect(parseRule({ type: "slot", conds: [{ axis: "aG", parts: ["g70"] }], slot: "psu", part: "psu8", qty: 2 }, ctx, "r3")).toMatchObject({ ok: false });
    expect(parseRule({ type: "bad", conds: [{ axis: "aG", parts: ["g70"] }] }, ctx, "r3")).toMatchObject({ ok: false });
  });
});
