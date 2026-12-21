// ビジネスレポート（売上・トラフィック）の読み方（ASIN・数字は作ったダミー）
import { describe, expect, it } from "vitest";
import { nextTrafficDay, parseTrafficReport, trafficReportOptions } from "@/lib/amazon/traffic-report-calc";

describe("ビジネスレポート", () => {
  it("1日ぶんを子 ASIN ごとに頼む（日本時間）", () => {
    expect(trafficReportOptions("2026-12-20")).toEqual({
      dataStartTime: "2026-12-20T00:00:00+09:00", dataEndTime: "2026-12-20T23:59:59+09:00", reportOptions: { dateGranularity: "DAY", asinGranularity: "CHILD" },
    });
  });
  it("セッション・ページビュー・注文の数・売上を読む。sessions がなければブラウザとアプリを足す。壊れた行は飛ばす", () => {
    const r = parseTrafficReport(JSON.stringify({ salesAndTrafficByAsin: [
      { parentAsin: "B0TESTP001", childAsin: "B0TESTC001", salesByAsin: { unitsOrdered: 2, orderedProductSales: { amount: 299600.0, currencyCode: "JPY" } }, trafficByAsin: { sessions: 120, pageViews: 180 } },
      { parentAsin: "B0TESTP001", childAsin: "b0testc002", salesByAsin: { unitsOrdered: 0, orderedProductSales: { amount: 0 } }, trafficByAsin: { browserSessions: 30, mobileAppSessions: 50, browserPageViews: 40, mobileAppPageViews: 70 } },
      { childAsin: "壊れた", trafficByAsin: { sessions: 1 } },
    ] }));
    expect(r.skipped).toBe(1);
    expect(r.rows).toEqual([
      { asin: "B0TESTC001", parentAsin: "B0TESTP001", sessions: 120, pageViews: 180, units: 2, sales: 299600 },
      { asin: "B0TESTC002", parentAsin: "B0TESTP001", sessions: 80, pageViews: 110, units: 0, sales: 0 },
    ]);
    expect(parseTrafficReport("not json").rows).toEqual([]);
  });
  it("次に頼む日：きのうから、まだの日を新しい順に。60日前まで", () => {
    expect(nextTrafficDay("2026-12-21", new Set())).toBe("2026-12-20");
    expect(nextTrafficDay("2026-12-21", new Set(["2026-12-20", "2026-12-19"]))).toBe("2026-12-18");
    const all = new Set(Array.from({ length: 60 }, (_, i) => new Date(Date.parse("2026-12-20T00:00:00Z") - i * 86_400_000).toISOString().slice(0, 10)));
    expect(nextTrafficDay("2026-12-21", all)).toBeNull();
  });
});
