// Amazon 広告 API の読み取り（作ったダミーの返事）
import { describe, expect, it } from "vitest";
import {
  adRatios,
  adsAuthorizeUrl,
  adsConfigFromEnv,
  breakevenAcosPct,
  campaignReportRequest,
  campaignStateLabel,
  jpSellerProfiles,
  lookbackRange,
  parseCampaignReport,
} from "@/lib/amazon-ads/calc";

describe("Amazon 広告 API", () => {
  it("鍵がそろっていなければ使わない。同意の画面は極東の窓口で、キャンペーン管理の権限だけ", () => {
    expect(adsConfigFromEnv({ ADS_CLIENT_ID: "x" })).toBeNull();
    expect(adsConfigFromEnv({ ADS_CLIENT_ID: "x", ADS_CLIENT_SECRET: "y", ADS_TOKEN_KEY: Buffer.alloc(16).toString("base64") })).toBeNull();
    const config = adsConfigFromEnv({ ADS_CLIENT_ID: "cid", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 1).toString("base64"), APP_URL: "https://zb.example/" })!;
    const url = new URL(adsAuthorizeUrl(config, "st"));
    expect(url.origin + url.pathname).toBe("https://apac.account.amazon.com/ap/oa");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cid",
      scope: "advertising::campaign_management",
      response_type: "code",
      redirect_uri: "https://zb.example/settings/amazon-ads/callback",
      state: "st",
    });
  });

  it("プロファイルは日本の出品者のものだけ", () => {
    expect(
      jpSellerProfiles([
        { profileId: 1234567890, countryCode: "JP", accountInfo: { type: "seller", name: "テストストア" } },
        { profileId: 222, countryCode: "US", accountInfo: { type: "seller", name: "x" } },
        { profileId: 333, countryCode: "JP", accountInfo: { type: "vendor", name: "x" } },
        "junk",
      ]),
    ).toEqual([{ profileId: "1234567890", name: "テストストア", countryCode: "JP", type: "seller" }]);
    expect(jpSellerProfiles({})).toEqual([]);
  });

  it("レポートの頼み方：スポンサープロダクト・キャンペーンごと・日ごと・GZIP の JSON", () => {
    expect(campaignReportRequest("2026-11-27", "2026-12-10")).toMatchObject({
      startDate: "2026-11-27",
      endDate: "2026-12-10",
      configuration: { adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spCampaigns", timeUnit: "DAILY", format: "GZIP_JSON", groupBy: ["campaign"] },
    });
    expect(lookbackRange("2026-12-11")).toEqual({ start: "2026-11-27", end: "2026-12-10" });
    expect(campaignReportRequest("2026-11-27", "2026-12-10", "sd").configuration).toMatchObject({ adProduct: "SPONSORED_DISPLAY", reportTypeId: "sdCampaigns" });
    expect(campaignReportRequest("2026-11-27", "2026-12-10", "sb").configuration.columns).toEqual(expect.arrayContaining(["sales", "purchases", "unitsSold"]));
  });

  it("SB・SD のレポートの行は sales・purchases・unitsSold で読む。状態は大文字小文字を問わない", () => {
    const r = parseCampaignReport(
      [{ date: "2026-12-01", campaignId: 2001, campaignName: "テスト SB", campaignStatus: "paused", impressions: 10, clicks: 1, cost: 50, sales: 9800, purchases: 1, unitsSold: 2, sales14d: 1 }],
      "sb",
    );
    expect(r.rows[0]).toMatchObject({ sales: 9800, orders: 1, units: 2, state: "paused" });
    expect(campaignStateLabel("paused")).toBe("一時停止");
    expect(campaignStateLabel(null)).toBe("—");
  });

  it("レポートの行：金額は円の整数に四捨五入。形のおかしい行は数えて捨てる", () => {
    const r = parseCampaignReport([
      { date: "2026-12-01", campaignId: 1001, campaignName: "テスト キャンペーン", campaignStatus: "ENABLED", campaignBudgetAmount: 3000, impressions: 1200, clicks: 30, cost: 1234.5, sales14d: 59800, purchases14d: 1, unitsSoldClicks14d: 1 },
      { date: "2026-12-02", campaignId: "1001", campaignName: "テスト キャンペーン", impressions: 0, clicks: 0, cost: 0 },
      { date: "2026/12/03", campaignId: 1001, campaignName: "x", impressions: 1, clicks: 0, cost: 0 },
      { date: "2026-12-03", campaignId: 1001, campaignName: "x", impressions: -1, clicks: 0, cost: 0 },
      { date: "2026-12-03", campaignId: 1001, campaignName: "x", impressions: 1.5, clicks: 0, cost: 0 },
    ]);
    expect(r.skipped).toBe(3);
    expect(r.rows).toEqual([
      { date: "2026-12-01", campaignId: "1001", name: "テスト キャンペーン", state: "ENABLED", dailyBudget: 3000, impressions: 1200, clicks: 30, cost: 1235, sales: 59800, orders: 1, units: 1 },
      { date: "2026-12-02", campaignId: "1001", name: "テスト キャンペーン", state: null, dailyBudget: null, impressions: 0, clicks: 0, cost: 0, sales: 0, orders: 0, units: 0 },
    ]);
  });

  it("ACOS・ROAS・CTR・CPC と損益分岐の ACOS（分母が 0 なら出さない）", () => {
    expect(adRatios({ impressions: 10000, clicks: 150, cost: 12000, sales: 80000, orders: 2 })).toEqual({ acosPct: 15, roas: 6.67, ctrPct: 1.5, cpc: 80 });
    expect(adRatios({ impressions: 0, clicks: 0, cost: 0, sales: 0, orders: 0 })).toEqual({ acosPct: null, roas: null, ctrPct: null, cpc: null });
    expect(breakevenAcosPct(60000, 400000)).toBe(13.6); // 60,000 ÷（400,000 × 1.1）
    expect(breakevenAcosPct(-1, 400000)).toBeNull();
  });
});
