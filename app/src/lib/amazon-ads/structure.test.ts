// 広告の中身の読み込み（テスト用 DB。Amazon の窓口はまねる。数字・名前は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { syncAdStructure } from "@/lib/amazon-ads/structure";
import { syncAds } from "@/lib/amazon-ads/sync";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 4).toString("base64") })!;
const call = { accessToken: "Atza|test", clientId: "amzn1.application-oa2-client.test", profileId: "1234567890" };
const calls: { url: string; method: string; headers: Record<string, string>; body: string | null }[] = [];
let spTargets: unknown[] = [];

const jpy = (v: number) => ({ monetaryBudgetValue: { monetaryBudget: { currencyCode: "JPY", value: v } } });
const spCampaigns = [
  { campaignId: "71001", name: "テスト SP オート", state: "ENABLED", adProduct: "SPONSORED_PRODUCTS", autoCreationSettings: { autoCreateTargets: true },
    budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: jpy(3000) }], status: { deliveryStatus: "DELIVERING" } },
  { campaignId: "71002", name: "テスト SP マニュアル", state: "PAUSED", adProduct: "SPONSORED_PRODUCTS", autoCreationSettings: { autoCreateTargets: false },
    budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: jpy(1500.4) }] },
];

const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  calls.push({ url: String(input), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body ? String(init.body) : null });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  if (url.pathname === "/reporting/reports") return json({ reportId: `rep-struct-${calls.length}`, status: "PENDING" });
  if (url.pathname.startsWith("/reporting/reports/")) return json({ status: "PENDING" });
  if (url.pathname.startsWith("/adsApi/v1/query/")) {
    const body = JSON.parse(String(init?.body)) as { adProductFilter: { include: string[] }; nextToken?: string };
    if (body.adProductFilter.include[0] === "SPONSORED_BRANDS") return json({ code: "FORBIDDEN", message: "Sponsored Brands is not enabled" }, 403);
    const res = url.pathname.split("/").pop();
    if (res === "campaigns") return body.nextToken ? json({ campaigns: [spCampaigns[1]] }) : json({ campaigns: [spCampaigns[0]], nextToken: "p2" });
    if (res === "adGroups")
      return json({ adGroups: [
        { adGroupId: "72001", campaignId: "71001", name: "オート", state: "ENABLED", bid: { currencyCode: "JPY", defaultBid: 45 } },
        { adGroupId: "72002", campaignId: "71002", name: "キーワード", state: "ENABLED", bid: { currencyCode: "JPY", defaultBid: 60 } },
        { adGroupId: "72999", campaignId: "79999", name: "親なし", state: "ENABLED", bid: { defaultBid: 10 } },
      ] });
    if (res === "ads")
      return json({ ads: [
        { adId: "73001", adGroupId: "72001", campaignId: "71001", state: "ENABLED", adType: "PRODUCT_AD",
          creative: { productCreative: { productCreativeSettings: { advertisedProduct: { productId: "ZB-G5070-R7-FBA", productIdType: "SKU", resolvedProductId: "B0TESTAAA1", resolvedProductIdType: "ASIN" } } } } },
      ] });
    if (res === "targets") return json({ targets: spTargets });
  }
  if (url.pathname.startsWith("/sd/")) {
    const res = url.pathname.split("/").pop();
    if (url.searchParams.get("startIndex") !== "0") return json([]);
    if (res === "campaigns") return json([{ campaignId: 74001, name: "テスト SD", state: "enabled", budget: 2000, budgetType: "daily", tactic: "T00020", costType: "cpc" }]);
    if (res === "adGroups") return json([{ adGroupId: 75001, campaignId: 74001, name: "SD グループ", state: "enabled", defaultBid: 30 }]);
    if (res === "productAds") return json([{ adId: 76001, adGroupId: 75001, campaignId: 74001, asin: "B0TESTAAA1", sku: "ZB-G5070-R7-FBA", state: "enabled" }]);
    if (res === "targets") return json([{ targetId: 77001, adGroupId: 75001, campaignId: 74001, state: "enabled", bid: 35, expressionType: "manual", expression: [{ type: "asinSameAs", value: "B0OTHER001" }] }]);
  }
  return json({}, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  const owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
  spTargets = [
    { targetId: "78001", campaignId: "71001", adGroupId: "72001", targetLevel: "AD_GROUP", targetType: "THEME", negative: false, state: "ENABLED",
      bid: { currencyCode: "JPY", bid: 50 }, targetDetails: { themeTarget: { matchType: "KEYWORDS_CLOSE_MATCH" } } },
    { targetId: "78002", campaignId: "71002", adGroupId: "72002", targetLevel: "AD_GROUP", targetType: "KEYWORD", negative: false, state: "ENABLED",
      bid: { currencyCode: "JPY", bid: 72.6 }, targetDetails: { keywordTarget: { keyword: "ゲーミングpc", matchType: "EXACT" } } },
    { targetId: "78003", campaignId: "71002", targetLevel: "CAMPAIGN", targetType: "KEYWORD", negative: true, state: "ENABLED",
      targetDetails: { keywordTarget: { keyword: "中古", matchType: "EXACT" } } },
  ];
});
afterAll(async () => {
  // ほかのテスト（実績の読み込み）が、ここで頼んだレポートを待たないように閉じておく
  await getPool().query(`UPDATE core.ad_report_requests SET status = 'failed', error = 'テストの後始末', finished_at = now() WHERE report_id LIKE 'rep-struct-%' AND status = 'pending'`);
  await getPool().end();
});

describe("広告の中身の読み込み", () => {
  it("SP は Ads API v1（ページをたどる）、SD は従来の API で読み、SB が使えなければ飛ばして記録", async () => {
    const r = await syncAdStructure(call, { kind: "system" }, fake);
    expect(r.unavailable).toEqual([{ product: "sb", error: "広告 API が 403 を返しました（Sponsored Brands is not enabled）。" }]);
    expect(r.counts.sp).toEqual({ campaigns: 2, adGroups: 2, ads: 1, targets: 3, skipped: 1 });
    expect(r.counts.sd).toEqual({ campaigns: 1, adGroups: 1, ads: 1, targets: 1, skipped: 0 });
    const v1 = calls.find((c) => c.url.endsWith("/adsApi/v1/query/campaigns"))!;
    expect(v1.method).toBe("POST");
    expect(v1.headers).toMatchObject({ "Amazon-Ads-ClientId": call.clientId, "Amazon-Advertising-API-Scope": "1234567890", "Content-Type": "application/json" });
    expect(JSON.parse(v1.body!)).toMatchObject({ adProductFilter: { include: ["SPONSORED_PRODUCTS"] }, stateFilter: { include: ["ENABLED", "PAUSED"] } });
    const sd = calls.find((c) => c.url.includes("/sd/campaigns"))!;
    expect(sd.headers).toMatchObject({ "Amazon-Advertising-API-ClientId": call.clientId });
  });

  it("キャンペーン（オート・マニュアル、予算は円の整数）、入札額、広告している ASIN、ターゲットを写す", async () => {
    const camps = await query<{ campaign_id: string; ad_product: string; state: string; daily_budget: number; targeting: string | null; cost_type: string | null }>(
      `SELECT campaign_id, ad_product, state, daily_budget::int, targeting, cost_type FROM core.ad_campaigns WHERE campaign_id IN ('71001','71002','74001') ORDER BY campaign_id`,
    );
    expect(camps).toEqual([
      { campaign_id: "71001", ad_product: "sp", state: "ENABLED", daily_budget: 3000, targeting: "auto", cost_type: null },
      { campaign_id: "71002", ad_product: "sp", state: "PAUSED", daily_budget: 1500, targeting: "manual", cost_type: null },
      { campaign_id: "74001", ad_product: "sd", state: "ENABLED", daily_budget: 2000, targeting: null, cost_type: "cpc" },
    ]);
    expect(await query(`SELECT ad_group_id, default_bid FROM core.ad_groups WHERE ad_group_id IN ('72001','72002','72999','75001') ORDER BY 1`)).toEqual([
      { ad_group_id: "72001", default_bid: 45 },
      { ad_group_id: "72002", default_bid: 60 },
      { ad_group_id: "75001", default_bid: 30 },
    ]);
    expect(await query(`SELECT ad_id, asins, seller_skus FROM core.ad_ads WHERE ad_id IN ('73001','76001') ORDER BY 1`)).toEqual([
      { ad_id: "73001", asins: ["B0TESTAAA1"], seller_skus: ["ZB-G5070-R7-FBA"] },
      { ad_id: "76001", asins: ["B0TESTAAA1"], seller_skus: ["ZB-G5070-R7-FBA"] },
    ]);
    expect(
      await query(`SELECT target_id, level, target_type, negative, match_type, expression, bid FROM core.ad_targets WHERE target_id LIKE '78%' OR target_id = '77001' ORDER BY 1`),
    ).toEqual([
      { target_id: "77001", level: "ad_group", target_type: "product", negative: false, match_type: "manual", expression: "B0OTHER001", bid: 35 },
      { target_id: "78001", level: "ad_group", target_type: "theme", negative: false, match_type: "KEYWORDS_CLOSE_MATCH", expression: "KEYWORDS_CLOSE_MATCH", bid: 50 },
      { target_id: "78002", level: "ad_group", target_type: "keyword", negative: false, match_type: "EXACT", expression: "ゲーミングpc", bid: 73 },
      { target_id: "78003", level: "campaign", target_type: "keyword", negative: true, match_type: "EXACT", expression: "中古", bid: null },
    ]);
  });

  it("読み直して見えなくなったものは ARCHIVED にする", async () => {
    spTargets = spTargets.slice(0, 2);
    await syncAdStructure(call, { kind: "system" }, fake);
    expect(await query(`SELECT state FROM core.ad_targets WHERE target_id = '78003'`)).toEqual([{ state: "ARCHIVED" }]);
    expect(await query(`SELECT state FROM core.ad_targets WHERE target_id = '78002'`)).toEqual([{ state: "ENABLED" }]);
  });

  it("実績の読み込みのついでに6時間おきに読む。中身が読めなくても実績の読み込みは成功のまま", async () => {
    const r = await syncAds(config, { kind: "system" }, "manual", "2026-12-11", fake);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.summary.structure).toMatchObject({ counts: { sp: { campaigns: 2 } } });
    const again = await syncAds(config, { kind: "system" }, "manual", "2026-12-11", fake);
    if (again.ok) expect(again.summary.structure).toBeUndefined();
  });
});

describe("キャンペーンと機種", () => {
  it("広告している ASIN から、出品を登録した機種が分かる", async () => {
    const { adCampaignsForMonth } = await import("@/lib/amazon-ads/summary");
    const [listing] = await query<{ asin: string; code: string }>(
      `SELECT l.asin, s.code FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id WHERE l.active ORDER BY l.id LIMIT 1`,
    );
    await getPool().query(`UPDATE core.ad_ads SET asins = $1 WHERE ad_id = '73001'`, [[listing.asin]]);
    await getPool().query(
      `INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-11-15', '71001', 100, 1, 50, 0, 0, 0)
       ON CONFLICT DO NOTHING`,
    );
    const row = (await adCampaignsForMonth("2026-11")).find((c) => c.campaignId === "71001")!;
    expect(row).toMatchObject({ targeting: "auto", skus: [listing.code] });
  });
});
