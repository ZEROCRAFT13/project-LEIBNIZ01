// 出品詳細レポートの読み方（DB・通信なし。出品はすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { decodeReport, likelyParent, parseListingsReport, suggestSku } from "./listings-report-calc";

describe("出品詳細レポート", () => {
  it("英語の見出し（タブ区切り）。FBA は AMAZON_ で始まる。セラー SKU の間の空白・日本語はそのまま読み、形のちがう行は skipped に入れる", () => {
    const text = [
      "item-name\tlisting-id\tseller-sku\tprice\tquantity\topen-date\tasin1\tfulfillment-channel\tstatus",
      "ゲーミングPC RTX 5070 白\t001\tZB-RTX7-W-FBA\t159800\t\t2026/12/01 10:00:00 JST\tB0HWTEST01\tAMAZON_JP\tActive",
      "ゲーミングPC RTX 5070 黒\t002\tZB-RTX7-B\t154,800\t3\t2026/12/01\tb0hwtest02\tDEFAULT\tActive",
      "空白入り\t003\t小物 A 1\t1\t1\t\tB0HWTEST03\tDEFAULT\tActive",
      `長すぎ\t004\t${"X".repeat(41)}\t1\t1\t\tB0HWTEST04\tDEFAULT\tActive`,
    ].join("\r\n");
    expect(parseListingsReport(text)).toEqual({ rows: [
      { sellerSku: "ZB-RTX7-W-FBA", asin: "B0HWTEST01", itemName: "ゲーミングPC RTX 5070 白", fulfillment: "fba", status: "Active", price: 159800, quantity: null, openDate: "2026/12/01 10:00:00 JST" },
      { sellerSku: "ZB-RTX7-B", asin: "B0HWTEST02", itemName: "ゲーミングPC RTX 5070 黒", fulfillment: "fbm", status: "Active", price: 154800, quantity: 3, openDate: "2026/12/01" },
      { sellerSku: "小物 A 1", asin: "B0HWTEST03", itemName: "空白入り", fulfillment: "fbm", status: "Active", price: 1, quantity: 1, openDate: null },
    ], skipped: [{ sellerSku: "X".repeat(41), asin: "B0HWTEST04" }] });
  });
  it("日本語の見出し。ASIN の欄がなければ、商品 ID の種類が ASIN（1）の商品 ID を使う", () => {
    const text = ["商品名\t出品者SKU\t価格\t数量\t商品IDタイプ\t商品ID\tフルフィルメント・チャンネル\tステータス", "親\tZB-PARENT\t\t\t1\tB0HWPARENT\tDEFAULT\t"].join("\n");
    const [r] = parseListingsReport(text).rows;
    expect(r).toMatchObject({ sellerSku: "ZB-PARENT", asin: "B0HWPARENT", fulfillment: "fbm", price: null, quantity: null, status: null });
    expect(likelyParent(r)).toBe(true);
    expect(likelyParent({ price: 100, quantity: 0, fulfillment: "fbm" })).toBe(false);
    expect(parseListingsReport("見出しだけ\n")).toEqual({ rows: [], skipped: [] });
    expect(parseListingsReport("")).toEqual({ rows: [], skipped: [] });
  });
  it("文字：UTF-8（先頭の BOM は取る）か Shift_JIS", () => {
    expect(decodeReport(new TextEncoder().encode("﻿seller-sku\t商品名"))).toBe("seller-sku\t商品名");
    // 「商品名」の Shift_JIS
    const sjis = new Uint8Array([...new TextEncoder().encode("seller-sku\t"), 0x8f, 0xa4, 0x95, 0x69, 0x96, 0xbc]);
    expect(decodeReport(sjis)).toBe("seller-sku\t商品名");
  });
  it("機種の提案：セラー SKU が機種のコードで始まり、次が区切り（いちばん長く合うもの）", () => {
    const skus = [
      { id: 1, code: "ZB-G5070" },
      { id: 2, code: "ZB-G5070-R7" },
      { id: 3, code: "ZB-G50" },
    ];
    expect(suggestSku("ZB-G5070-R7-FBA", skus)?.id).toBe(2);
    expect(suggestSku("zb-g5070-r7", skus)?.id).toBe(2);
    expect(suggestSku("ZB-G5070-W", skus)?.id).toBe(1);
    expect(suggestSku("ZB-G5070X", skus)).toBeNull();
    expect(suggestSku("OTHER-1", skus)).toBeNull();
  });
});
