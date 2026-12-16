// 出品から機種の案を作る決め方（DB・通信なし。商品名・SKU はすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { codeFromSellerSku, isActiveStatus, matchPartModels, parseSpec, proposeSkus, type SourceListing } from "./listing-skus-calc";

describe("商品名から構成を読む", () => {
  it("よくある書き方", () => {
    expect(parseSpec("TESTBRAND ゲーミングPC デスクトップ Ryzen 5 5500 16GB RTX3050 512GB SSD Windows11 Home")).toEqual({
      cpu: "Ryzen 5 5500", gpu: "RTX 3050", memoryGb: 16, ssdGb: 512, os: "Windows 11 Home", refurb: false, pc: true,
    });
    expect(parseSpec("ダミー デスクトップ ゲーミングPC RYzen 5 7500F 16GB 1TB SSD RTX5060")).toMatchObject({ cpu: "Ryzen 5 7500F", gpu: "RTX 5060", memoryGb: 16, ssdGb: 1000, os: null });
    expect(parseSpec("ダミー 認定再生メモリ使用 ゲーミングPC Ryzen 5 5500 32GB 1TB RX6600")).toMatchObject({ gpu: "RX 6600", memoryGb: 32, ssdGb: 1000, refurb: true });
  });
  it("GPU のビデオメモリ・M.2 の書き方・全角・Ti/SUPER/XT", () => {
    expect(parseSpec("ゲーミングPC Ryzen 5 5500 RTX3050 6GB搭載 M.2 500GB(PCIe3.0)SSD DDR4 16GB")).toMatchObject({ gpu: "RTX 3050", memoryGb: 16, ssdGb: 500 });
    expect(parseSpec("ゲーミングPC Core i5-12400F RTX 4060 8GB メモリ 32GB SSD 1TB")).toMatchObject({ cpu: "Core i5-12400F", gpu: "RTX 4060", memoryGb: 32, ssdGb: 1000 });
    expect(parseSpec("ＲＴＸ５０７０ Ｔｉ　Ｒｙｚｅｎ　７　９７００Ｘ　３２ＧＢ（１６ＧＢ×２）　２ＴＢ")).toMatchObject({ cpu: "Ryzen 7 9700X", gpu: "RTX 5070 Ti", memoryGb: 32, ssdGb: 2000 });
    expect(parseSpec("RTX 4070 Ti SUPER Core Ultra 7 265K 64GB 2TB NVMe")).toMatchObject({ cpu: "Core Ultra 7 265K", gpu: "RTX 4070 Ti SUPER", memoryGb: 64 });
    expect(parseSpec("Radeon RX 7600 XT i7 14700F 16GB 1TB HDD 512GB SSD")).toMatchObject({ gpu: "RX 7600 XT", cpu: "Core i7-14700F", ssdGb: 512 });
    expect(parseSpec("Ryzen 7 8700G 16GB 512GB Windows 11 Pro")).toMatchObject({ gpu: null, os: "Windows 11 Pro" });
  });
  it("PC でないもの", () => {
    expect(parseSpec("ダミーのトラベルポーチ ガジェットポーチ 収納")).toMatchObject({ pc: false, memoryGb: null, ssdGb: null });
    expect(isActiveStatus("Active")).toBe(true);
    expect(isActiveStatus("出品中")).toBe(true);
    expect(isActiveStatus("Inactive")).toBe(false);
    expect(isActiveStatus(null)).toBe(false);
  });
});

describe("型番の候補", () => {
  const models = [
    { id: 1, category: "gpu", maker: "MSI", modelNo: "RTX 5060 VENTUS 2X 8G", name: "GeForce RTX 5060" },
    { id: 2, category: "gpu", maker: "MSI", modelNo: "RTX 5060 Ti VENTUS", name: "GeForce RTX 5060 Ti 16G" },
    { id: 3, category: "cpu", maker: "AMD", modelNo: "100-100000457BOX", name: "Ryzen 5 5500 BOX" },
    { id: 4, category: "cpu", maker: "AMD", modelNo: "X", name: "Ryzen 5 5500X3D" },
    { id: 5, category: "os", maker: "Microsoft", modelNo: "KW9-00660", name: "Windows 11 Home DSP" },
    { id: 6, category: "cpu", maker: "Intel", modelNo: "BX8071512400F", name: "Core i5-12400F" },
  ];
  it("前後に別の型番が続くものは入れない", () => {
    expect(matchPartModels("gpu", "RTX 5060", models)).toEqual([1]);
    expect(matchPartModels("gpu", "RTX 5060 Ti", models)).toEqual([2]);
    expect(matchPartModels("cpu", "Ryzen 5 5500", models)).toEqual([3]);
    expect(matchPartModels("cpu", "Core i5-12400F", models)).toEqual([6]);
    expect(matchPartModels("os", "Windows 11 Home", models)).toEqual([5]);
    expect(matchPartModels("os", "Windows 11", models)).toEqual([]); // エディションが分からなければ選ばない
  });
});

describe("機種の案", () => {
  const L = (sellerSku: string, fulfillment: "fba" | "fbm", itemName: string, price: number | null = 100000): SourceListing => ({ sellerSku, asin: `B0${sellerSku.replace(/[^A-Z0-9]/g, "").padEnd(8, "X").slice(0, 8)}`, itemName, fulfillment, price });
  it("同じ構成の FBA と自社出荷は1機種。同じ出荷方法が2つなら分ける。読めないもの・部品は1つずつ", () => {
    const name = "ゲーミングPC Ryzen 5 5500 16GB RTX3050 512GB SSD";
    const ps = proposeSkus(
      [
        L("DUM-A1", "fba", name, 115000),
        L("DUM-A1-FBM", "fbm", `${name} Windows11`, 119800),
        L("DUM-A2", "fba", name, 114000),
        L("DUM-POUCH", "fba", "ダミーポーチ", 1200),
        L("DUM-X", "fbm", "ゲーミングPC RTX 5060 ハイスペック"),
      ],
      [{ code: "DUM-A2", name: "ほかの機種" }],
      [],
    );
    expect(ps.map((p) => [p.code, p.kind, p.fulfillment, p.listPrice])).toEqual([
      ["DUM-A1", "pc", "both", 115000],
      ["DUM-A2-2", "pc", "fba", 114000], // コードがぶつかるので -2
      ["DUM-X", "pc", "fbm", 100000],
      ["DUM-POUCH", "parts", "fba", 1200],
    ]);
    const a = ps[0];
    expect(a.key).toBe("DUM-A1,DUM-A1-FBM");
    expect(a.name).toBe("ゲーミングPC Ryzen 5 5500 / RTX 3050 / メモリ16GB / SSD 512GB");
    expect(a.slots.map((s) => `${s.slot}:${s.label}`)).toEqual(["CPU:Ryzen 5 5500", "GPU:RTX 3050", "MEMORY:16GB", "SSD:512GB"]);
    expect(a.notes.join()).toContain("読めなかった：OS");
    expect(ps[2].notes.join()).toContain("まとめていません");
    expect(ps[3]).toMatchObject({ name: "ダミーポーチ", slots: [] });
  });
  it("名前から読んだ構成が同じ機種がもうあれば「似た機種」", () => {
    const [p] = proposeSkus([L("DUM-B", "fba", "Ryzen 5 5500 16GB RTX3050 512GB")], [{ code: "ZB-OLD", name: "ゲーミングPC Ryzen 5 5500 / RTX 3050 / メモリ16GB / SSD 512GB" }], []);
    expect(p.similar).toBe("ZB-OLD");
  });
  it("機種コード", () => {
    const used = new Set<string>(["ZB56-B"]);
    expect(codeFromSellerSku("zb56-b", used, "B0TEST0001")).toBe("ZB56-B-2");
    expect(codeFromSellerSku("ZB 58_B/x", used, "B0TEST0001")).toBe("ZB-58-B-X");
    expect(codeFromSellerSku("--", used, "B0TEST0001")).toBe("AMZ-B0TEST0001");
    expect(codeFromSellerSku("A".repeat(40), used, "B0TEST0001")).toHaveLength(30);
  });
});
