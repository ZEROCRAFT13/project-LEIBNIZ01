// 輸入の書類の読み取り（作り物の書類）
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { cartonRange, parseDoc, toFen } from "@/lib/import-docs/parse";
import { readWorkbook, SheetError } from "@/lib/import-docs/sheet";
import { importFiles, makeXls, makeXlsx, OCS } from "@/test/import-docs-fixtures";

const read = async (name: string) => parseDoc(await readWorkbook((await importFiles()).find((f) => f.name === name)!.bytes));

describe("Excel の読み取り", () => {
  it("xlsx：共有の文字（ふりがなは除く）・数・結合したセルを読む", async () => {
    const [s] = await readWorkbook(await makeXlsx([["A&B <1>", null], [1.5, "x"], [null, null]], ["A2:A3"]));
    expect(s.rows).toEqual([["A&B <1>"], ["1.5", "x"], ["1.5"]]);
  });
  it("xls：途中で切れた文字列・縮めた数・小数を読む", async () => {
    const [s] = await readWorkbook(makeXls([["長い見出しの文字", 26], ["b", 2.8, -3]]));
    expect(s).toEqual({ name: "invoice", rows: [["長い見出しの文字", "26"], ["b", "2.8", "-3"]] });
  });
  it("Excel でないもの・壊れたものは、理由を付けて断る", async () => {
    await expect(readWorkbook(new TextEncoder().encode("a,b"))).rejects.toThrow(SheetError);
    await expect(readWorkbook(makeXls(OCS).subarray(0, 700))).rejects.toThrow(SheetError);
    await expect(readWorkbook(makeXls(OCS).subarray(0, 40))).rejects.toThrow(SheetError);
    await expect(readWorkbook(await new JSZip().file("a.txt", "x").generateAsync({ type: "uint8array" }))).rejects.toThrow(SheetError);
  });
});

describe("書類の見分けと読み取り", () => {
  it("注文一覧：取り消した注文に印を付け、金額は分で持つ", async () => {
    const d = await read("orders.xlsx");
    if (d.kind !== "orders") throw new Error(d.kind);
    expect(d.lines).toHaveLength(8);
    expect(d.lines[3]).toMatchObject({ key: "Y9-260101003#9-4", nickname: "テストマウスパッド", qty: 30, unitFen: 100, netFen: 6000, cancelled: false });
    expect(d.lines[7].cancelled).toBe(true);
  });
  it("入出金明細：両替のレートと、商品代・送料の内訳", async () => {
    const d = await read("ledger.xlsx");
    if (d.kind !== "ledger") throw new Error(d.kind);
    expect(d.entries.at(-1)).toMatchObject({ txnNo: "Y9-D260105001", fen: 80000, rate: 205000 });
    expect(d.entries[0]).toMatchObject({ ref: "Y9-260101002", fen: 5800, goodsFen: 5400, shipFen: 400, rate: null });
  });
  it("出荷リスト：結合した箱番号を行ごとに読み、注文番号の後ろの -1 を外す", async () => {
    const d = await read("packing.xlsx");
    if (d.kind !== "packing") throw new Error(d.kind);
    expect(d.rows.map((r) => [r.orderNo, r.qty, r.unitFen, r.cartons])).toEqual([["Y9-260101001", 10, 5000, "1~10"], ["", 4, 1000, "11"], ["Y9-260101003", 10, 200, "11"]]);
  });
  it("インボイス：便の番号・商品の行・箱の表だけを読み、宛先は持たない", async () => {
    const sea = await read("tw.xlsx");
    expect(sea).toMatchObject({ kind: "invoice", invoice: { shipNo: "6000000001", via: "sea", cartons: [{ from: 1, to: 10, volumeMl: 60000, weightG: 6000 }, { from: 11, to: 11, volumeMl: 18000 }] } });
    if (sea.kind === "invoice") expect(sea.invoice.rows.map((r) => [r.qty, r.unitFen, r.cartons])).toEqual([[10, 5000, "1~10"], [4, 1000, "11"], [10, 200, "11"]]);
    expect(JSON.stringify(sea)).not.toContain("ダミー県");
    expect(await read("ocs.xls")).toMatchObject({ kind: "invoice", invoice: { shipNo: "26000000002", via: "ocs", rows: [{ qty: 20, unitFen: 200 }, { qty: 10, unitFen: 700 }, { qty: 10, unitFen: 900 }] } });
  });
  it("ほかの表は unknown。読めない行は黙って飛ばさない", async () => {
    expect(parseDoc([{ name: "x", rows: [["品名", "数"], ["a", "1"]] }])).toEqual({ kind: "unknown" });
    expect(() => parseDoc([{ name: "x", rows: [["代購", "代购单号", "商品名", "规格", "数量(pcs)", "箱数", "提出单价(元)"], ["", "Y", "a", "", "?", "", "1"]] }])).toThrow("2行目");
  });
  it("元の金額と箱番号", () => {
    expect([toFen("1,234.5"), toFen("0.88"), toFen("-641.0"), toFen(""), toFen("1.2.3")]).toEqual([123450, 88, -64100, null, null]);
    expect([cartonRange("11～30"), cartonRange("4"), cartonRange("5-2"), cartonRange("x")]).toEqual([{ from: 11, to: 30 }, { from: 4, to: 4 }, null, null]);
  });
});
