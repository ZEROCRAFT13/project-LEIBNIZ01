// 輸入の諸費用の振り分け（ダミーの買い付け）
import { describe, expect, it } from "vitest";
import { allocateImportCosts, basisFor, parseCostAmount, parseDuty, type ImportGoodsLine } from "@/lib/import-calc";

// ケース 100台（容積 60L・重さ 8kg）とファン 500個（1.5L・0.3kg）
const caseLine: ImportGoodsLine = { qty: 100, goods: 300_000, volumeMl: 60_000, weightG: 8_000, duty: null };
const fanLine: ImportGoodsLine = { qty: 500, goods: 100_000, volumeMl: 1_500, weightG: 300, duty: null };

describe("基準の選び方", () => {
  it("国際送料は容積 → 重さ → 数。輸入消費税は振り分けない。それ以外は商品代", () => {
    expect(basisFor("intl_shipping", [caseLine, fanLine])).toBe("volume");
    expect(basisFor("intl_shipping", [caseLine, { ...fanLine, volumeMl: null }])).toBe("weight");
    expect(basisFor("intl_shipping", [caseLine, { ...fanLine, volumeMl: null, weightG: null }])).toBe("qty");
    expect(basisFor("import_vat", [caseLine])).toBe("none");
    expect(basisFor("agent_fee", [caseLine])).toBe("goods");
    expect(basisFor("duty", [caseLine, fanLine])).toBe("goods");
    expect(basisFor("duty", [{ ...caseLine, duty: 9000 }, { ...fanLine, duty: 3000 }])).toBe("duty");
    expect(basisFor("duty", [{ ...caseLine, duty: 9000 }, fanLine])).toBe("goods"); // 一部だけでは使わない
  });
});

describe("振り分け", () => {
  it("国際送料 15万円を容積で：ケース 6,000L、ファン 750L → 133,333 と 16,667", () => {
    const r = allocateImportCosts([caseLine, fanLine], [{ kind: "intl_shipping", amount: 150_000 }]);
    expect(r.perLine).toEqual([133_333, 16_667]);
    expect(r.total).toBe(150_000);
  });

  it("諸費用ごとに基準を変えて足す。輸入消費税は入れない。合計は消費税以外の諸費用と合う", () => {
    const r = allocateImportCosts(
      [caseLine, fanLine],
      [
        { kind: "intl_shipping", amount: 150_000 },
        { kind: "agent_fee", amount: 20_000 }, // 商品代 3:1 → 15,000 / 5,000
        { kind: "import_vat", amount: 57_000 },
      ],
    );
    expect(r.perLine).toEqual([148_333, 21_667]);
    expect(r.total).toBe(170_000);
    expect(r.bases.map((b) => b.basis)).toEqual(["volume", "goods", "none"]);
  });

  it("関税は書類の品目ごとの額があれば、その比で（合計が請求と違っても請求の額に合わせる）", () => {
    const r = allocateImportCosts(
      [{ ...caseLine, duty: 9_000 }, { ...fanLine, duty: 3_000 }],
      [{ kind: "duty", amount: 12_001 }],
    );
    expect(r.perLine).toEqual([9_001, 3_000]);
  });

  it("商品の行がなければ振り分けない", () => {
    expect(allocateImportCosts([], [{ kind: "agent_fee", amount: 1000 }])).toMatchObject({ perLine: [], total: 0 });
  });
});

describe("入力", () => {
  it("諸費用の額は1円以上の整数。関税は空なら null", () => {
    expect(parseCostAmount("150,000円")).toEqual({ ok: true, value: 150000 });
    expect(parseCostAmount("０")).toMatchObject({ ok: false });
    expect(parseCostAmount("1.5")).toMatchObject({ ok: false });
    expect(parseDuty("")).toEqual({ ok: true, value: null });
    expect(parseDuty("0")).toEqual({ ok: true, value: 0 });
    expect(parseDuty("-1")).toMatchObject({ ok: false });
  });
});
