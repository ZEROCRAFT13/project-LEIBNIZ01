// シリーズごとの広告の集計と TACoS（追加設計書 5章）。SKU・ASIN・金額は作ったダミー
import { describe, expect, it } from "vitest";
import { splitCampaignRows, summarizeSeries, type SeriesRef } from "@/lib/amazon-ads/series-calc";

const meister: SeriesRef = { key: "series:1", name: "テスト MEISTER", inLedger: true };
const raven: SeriesRef = { key: "series:2", name: "テスト RAVEN", inLedger: true };
const bySku = new Map([
  ["M-01", meister],
  ["M-02", meister],
  ["R-01", raven],
]);
const byAsin = new Map([
  ["B0TESTM001", meister],
  ["B0TESTM002", meister],
  ["B0TESTR001", raven],
]);

describe("シリーズごとの集計", () => {
  it("広告した商品を出品 → シリーズでまとめ、TACoS ＝ 広告費 ÷ 全体の売上、ACOS ＝ 広告費 ÷ 広告経由の売上", () => {
    const r = summarizeSeries(
      bySku,
      byAsin,
      [
        { sellerSku: "M-01", asin: "B0TESTM001", impressions: 1000, clicks: 30, cost: 2400, sales: 300000, orders: 2, sameSkuSales: 150000 },
        { sellerSku: "M-02", asin: "B0TESTM002", impressions: 500, clicks: 10, cost: 800, sales: 0, orders: 0, sameSkuSales: 0 },
        { sellerSku: null, asin: "B0TESTR001", impressions: 200, clicks: 5, cost: 400, sales: 0, orders: 0, sameSkuSales: 0 },
        { sellerSku: "X-99", asin: null, impressions: 10, clicks: 1, cost: 77, sales: 0, orders: 0, sameSkuSales: 0 },
      ],
      [
        { advertisedSku: "M-01", advertisedAsin: "B0TESTM001", purchasedAsin: "B0TESTM002", sales: 100000, orders: 1 }, // シリーズの中で買い替わり
        { advertisedSku: "M-01", advertisedAsin: "B0TESTM001", purchasedAsin: "B0TESTR001", sales: 50000, orders: 1 }, // シリーズの外へ
      ],
      [
        { sellerSku: "M-01", sales: 400000 },
        { sellerSku: "M-02", sales: 240000 },
        { sellerSku: "R-01", sales: 0 },
      ],
    );
    expect(r.unknownCost).toBe(77);
    expect(r.rows.map((x) => [x.name, x.cost, x.clicks, x.adSales, x.sameSkuSales, x.otherInSeries, x.otherOutside, x.totalSales, x.acosPct, x.tacosPct])).toEqual([
      ["テスト MEISTER", 3200, 40, 300000, 150000, 100000, 50000, 640000, 1.1, 0.5],
      ["テスト RAVEN", 400, 5, 0, 0, 0, 0, 0, null, null],
    ]);
  });

  it("広告費の多い順。全体の売上だけのシリーズも出す（広告していないシリーズの TACoS は0%）", () => {
    const r = summarizeSeries(bySku, byAsin, [], [], [{ sellerSku: "R-01", sales: 120000 }]);
    expect(r.rows).toEqual([expect.objectContaining({ name: "テスト RAVEN", cost: 0, totalSales: 120000, tacosPct: 0, acosPct: null })]);
  });
});

describe("SB・SD の実績を ASIN で等分する（追加設計書 5章）", () => {
  it("円・回は整数。割り切れない分は先頭の ASIN へ。ASIN がないキャンペーンは振り分けない", () => {
    const rows = splitCampaignRows([
      { impressions: 100, clicks: 10, cost: 1001, sales: 30000, orders: 1, asins: ["B0TESTBBB1", "B0TESTAAA1", "B0TESTAAA1"] },
      { impressions: 5, clicks: 1, cost: 50, sales: 0, orders: 0, asins: [] },
    ]);
    expect(rows.map((r) => [r.asin, r.cost, r.clicks, r.orders, r.sales])).toEqual([
      ["B0TESTAAA1", 501, 5, 1, 15000],
      ["B0TESTBBB1", 500, 5, 0, 15000],
    ]);
    expect(rows.reduce((a, r) => a + r.cost, 0)).toBe(1001);
  });
});
