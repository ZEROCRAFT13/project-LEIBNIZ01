import { describe, expect, it } from "vitest";
import { addPicks, filterListings, groupListings, seriesMark, unknownAsins, type PickListing } from "@/lib/amazon-ads/listing-picks-calc";

const l = (id: number, skuCode: string, o: Partial<PickListing> = {}): PickListing => ({
  id, skuCode, skuName: `名前${id}`, sellerSku: `${skuCode}-S`, asin: `B0TEST000${id}`, fulfillment: "fbm", kind: "pc", role: "normal", seriesName: null, ...o,
});

describe("seriesMark", () => {
  it.each([
    ["LX-MEIR5F-5060-16D5-21P4CM3DHP", "MEI"],
    ["LX-MEIR7X3D-5070-32D5", "MEI"],
    ["LX-MEII7-5070", "MEI"],
    ["LX-RAVU7-5080", "RAV"],
    ["LX-RAVENIX-R7", "RAVENIX"],
    ["LX-MCP1B", "MCP"],
    ["LX-F01B", null],
    ["ZB-G5060-R5", null],
    ["ABC", null],
  ])("%s → %s", (code, mark) => expect(seriesMark(code)).toBe(mark));
});

const list = [
  l(1, "LX-F01B", { kind: "parts", skuName: "ポーチ" }),
  l(2, "LX-MEIR5F-5060-32D5", { skuName: "Ryzen 5 / RTX 5060 / メモリ32GB" }),
  l(3, "LX-MEIR5F-5060-16D5", { skuName: "Ryzen 5 / RTX 5060 / メモリ16GB" }),
  l(4, "LX-RAVR7-5070", { seriesName: "RAVENIX" }),
  l(5, "ZB-G5060-R5"),
];

describe("groupListings", () => {
  it("台帳のシリーズ、小物、SKU の記号、その他に分ける（多い順、その他は最後）", () => {
    const g = groupListings([...list, l(6, "ZB-G5070-R7"), l(7, "ZB-G5080-R7")]);
    expect(g.map((x) => [x.label, x.ids])).toEqual([
      ["MEI", ["2", "3"]],
      ["RAVENIX", ["4"]],
      ["小物", ["1"]],
      ["その他", ["5", "6", "7"]],
    ]);
  });
});

describe("filterListings", () => {
  const run = (o: Partial<Parameters<typeof filterListings>[1]>) => filterListings(list, { group: null, text: "", sort: "sku", picks: [], ...o }).map((x) => x.id);
  it("シリーズで絞り込み、SKU 順に並べる", () => expect(run({ group: groupListings(list)[0] })).toEqual([3, 2]));
  it("言葉は全部含むものだけ。全角・大文字小文字は区別しない", () => {
    expect(run({ text: "ｍｅｉ　32gb" })).toEqual([2]);
    expect(run({ text: "ravenix" })).toEqual([4]);
    expect(run({ text: "ない言葉" })).toEqual([]);
  });
  it("貼り付けた ASIN は、どれかに合うものを出す。ほかの言葉とは両方", () => {
    expect(run({ text: "B0TEST0001\nB0TEST0004,b0test0009" })).toEqual([1, 4]);
    expect(run({ text: "B0TEST0001 B0TEST0004 ravenix" })).toEqual([4]);
    expect(unknownAsins(list, "B0TEST0001、B0TEST0009")).toEqual(["B0TEST0009"]);
  });
  it("選んだものを上にする", () => expect(run({ sort: "picked", picks: ["5"] })[0]).toBe(5));
  it("もとの並びは変えない", () => {
    run({ sort: "name" });
    expect(list.map((x) => x.id)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("addPicks", () => {
  it("重ならずに足す", () => expect(addPicks(["1"], ["1", "2"], 50)).toEqual({ picks: ["1", "2"], dropped: 0 }));
  it("上限を超える分は足さず、数を返す", () => expect(addPicks(["1"], ["2", "3", "4"], 2)).toEqual({ picks: ["1", "2"], dropped: 2 }));
});
