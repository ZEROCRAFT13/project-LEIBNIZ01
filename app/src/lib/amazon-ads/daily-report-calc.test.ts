// 日ごとの実績のレポートの中身と、次に頼む期間の決め方（数字・言葉は作ったダミー）
import { describe, expect, it } from "vitest";
import { lookbackRange } from "@/lib/amazon-ads/calc";
import { BACKFILL_DAYS, dailyReportRequest, dateOf, nextDailyRange, parseDailyReport } from "@/lib/amazon-ads/daily-report-calc";

describe("日ごとのレポートを頼む中身", () => {
  it("timeUnit は DAILY で date の列が入る。種類ごとの reportTypeId と groupBy", () => {
    const st = dailyReportRequest("sp", "search_terms_daily", "2026-12-01", "2026-12-14");
    expect(st.configuration).toMatchObject({ reportTypeId: "spSearchTerm", groupBy: ["searchTerm"], timeUnit: "DAILY" });
    expect(st.configuration.columns).toEqual(expect.arrayContaining(["date", "searchTerm", "sales14d"]));
    expect(dailyReportRequest("sp", "advertised_product", "2026-12-01", "2026-12-14").configuration).toMatchObject({ reportTypeId: "spAdvertisedProduct", groupBy: ["advertiser"] });
    const pp = dailyReportRequest("sp", "purchased_product", "2026-12-01", "2026-12-14").configuration;
    expect(pp).toMatchObject({ reportTypeId: "spPurchasedProduct", groupBy: ["asin"] });
    expect(pp.columns).toEqual(expect.arrayContaining(["purchasedAsin", "salesOtherSku14d"]));
    expect(dailyReportRequest("sd", "targeting_daily", "2026-12-01", "2026-12-14").configuration.columns).toContain("sales");
  });

  it("31日を超える期間・逆の期間・ない種類は頼まない", () => {
    expect(() => dailyReportRequest("sp", "targeting_daily", "2026-11-01", "2026-12-02")).toThrow();
    expect(dailyReportRequest("sp", "targeting_daily", "2026-11-01", "2026-12-01").startDate).toBe("2026-11-01"); // ちょうど31日
    expect(() => dailyReportRequest("sp", "targeting_daily", "2026-12-10", "2026-12-01")).toThrow();
    expect(() => dailyReportRequest("sd", "search_terms_daily", "2026-12-01", "2026-12-14")).toThrow();
    expect(() => dailyReportRequest("sb", "purchased_product", "2026-12-01", "2026-12-14")).toThrow();
  });
});

describe("次に頼む期間", () => {
  const today = "2026-12-21";
  const lb = lookbackRange(today); // 2026-12-07..2026-12-20
  it("きのうまでの14日をまだ頼んでいなければ、それを頼む", () => {
    expect(lb).toEqual({ start: "2026-12-07", end: "2026-12-20" });
    expect(nextDailyRange(today, lb, false, null)).toEqual(lb);
    expect(nextDailyRange(today, lb, false, "2026-10-01")).toEqual(lb);
  });
  it("頼んであれば、いちばん古い日の前を31日ずつ、60日前までさかのぼる", () => {
    const first = nextDailyRange(today, lb, true, "2026-12-07");
    expect(first).toEqual({ start: "2026-11-06", end: "2026-12-06" });
    const second = nextDailyRange(today, lb, true, first!.start);
    expect(second).toEqual({ start: "2026-10-22", end: "2026-11-05" }); // 60日前（10-22）で止める
    expect(nextDailyRange(today, lb, true, second!.start)).toBeNull();
    expect(BACKFILL_DAYS).toBe(60);
  });
});

describe("日ごとのレポートの行", () => {
  it("検索語句：日付は期間の中だけ。壊れた行・マイナスは飛ばす。SP は sales14d", () => {
    const body = [
      { date: "2026-12-10", campaignId: 61001, adGroupId: 62001, keywordId: 63002, keyword: "close-match", matchType: "TARGETING_EXPRESSION_PREDEFINED",
        searchTerm: "ゲーミングpc rtx5070", impressions: 20, clicks: 2, cost: 120.4, sales14d: 129800, purchases14d: 1, unitsSoldClicks14d: 1 },
      { date: "20261211", campaignId: "61001", keyword: "ゲーミングpc", searchTerm: "ゲーミングpc 安い", impressions: 5, clicks: 1, cost: 60, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
      { date: "2026-11-01", campaignId: 61001, keyword: "x", searchTerm: "期間の外", impressions: 1, clicks: 0, cost: 0 },
      { date: "2026-12-12", campaignId: 61001, keyword: "x", searchTerm: "マイナス", impressions: 1, clicks: -1, cost: 0 },
      { date: "2026-12-12", keyword: "x", searchTerm: "キャンペーンがない" },
    ];
    const r = parseDailyReport(body, "sp", "search_terms_daily", "2026-12-07", "2026-12-20");
    expect(r.kind).toBe("search_terms_daily");
    expect(r.skipped).toBe(3);
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ date: "2026-12-10", campaignId: "61001", targetId: "63002", cost: 120, sales: 129800, orders: 1, searchTerm: "ゲーミングpc rtx5070" });
    expect(r.rows[1].date).toBe("2026-12-11");
  });

  it("広告した商品：ASIN か SKU が要る。同じ SKU の分も読む", () => {
    const r = parseDailyReport(
      [
        { date: "2026-12-10", campaignId: 61001, adGroupId: 62001, adId: 67001, advertisedAsin: "b0test0001", advertisedSku: "ZB-TEST-01",
          impressions: 100, clicks: 4, cost: 320, sales14d: 259600, purchases14d: 2, unitsSoldClicks14d: 2, attributedSalesSameSku14d: 129800, purchasesSameSku14d: 1 },
        { date: "2026-12-10", campaignId: 61001, impressions: 1, clicks: 0, cost: 0 },
      ],
      "sp", "advertised_product", "2026-12-07", "2026-12-20",
    );
    expect(r.skipped).toBe(1);
    expect(r.rows[0]).toMatchObject({ asin: "B0TEST0001", sellerSku: "ZB-TEST-01", sales: 259600, orders: 2, sameSkuSales: 129800, sameSkuOrders: 1 });
  });

  it("購入商品：買われた ASIN が要る。別の商品の分（OtherSku14d）を読む", () => {
    const r = parseDailyReport(
      [
        { date: "2026-12-10", campaignId: 61001, adGroupId: 62001, keywordId: 63001, matchType: "EXACT", advertisedAsin: "B0TEST0001", advertisedSku: "ZB-TEST-01",
          purchasedAsin: "B0TEST0002", purchasesOtherSku14d: 1, unitsSoldOtherSku14d: 1, salesOtherSku14d: 149800 },
        { date: "2026-12-10", campaignId: 61001, purchasedAsin: "壊れた", purchasesOtherSku14d: 1 },
      ],
      "sp", "purchased_product", "2026-12-07", "2026-12-20",
    );
    expect(r.skipped).toBe(1);
    expect(r.rows[0]).toMatchObject({ purchasedAsin: "B0TEST0002", advertisedAsin: "B0TEST0001", targetId: "63001", orders: 1, sales: 149800 });
  });

  it("日付の読み方", () => {
    expect(dateOf("2026-12-10", "2026-12-01", "2026-12-31")).toBe("2026-12-10");
    expect(dateOf(20261210, "2026-12-01", "2026-12-31")).toBe("2026-12-10");
    expect(dateOf("2026-13-40", "2026-01-01", "2026-12-31")).toBeNull();
    expect(dateOf("x", "2026-01-01", "2026-12-31")).toBeNull();
  });
});
