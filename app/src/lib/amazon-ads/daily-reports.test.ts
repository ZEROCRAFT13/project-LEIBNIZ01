// 広告の実績を日ごとの行で残す読み込み（テスト用 DB。広告 API はまねる。数字・言葉・ASIN は作ったダミー）
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncDailyReports } from "@/lib/amazon-ads/daily-reports";
import { getPool, query } from "@/lib/db";

const call = { accessToken: "Atza|test", clientId: "amzn1.application-oa2-client.test", profileId: "1234567890" };
type Req = { type: string; start: string; end: string };
const requested: Req[] = [];
let ready = false;
let searchRows: unknown[] = [];
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.pathname === "/reporting/reports" && init?.method === "POST") {
    const b = JSON.parse(String(init.body)) as { startDate: string; endDate: string; configuration: { reportTypeId: string; timeUnit: string } };
    const type = b.configuration.reportTypeId;
    if (b.configuration.timeUnit !== "DAILY") return json({ code: "400", detail: "テスト：日ごとでない" }, 400);
    if (type === "sbSearchTerm") return json({ code: "400", detail: "テスト：SB の検索語句は読めない" }, 400);
    requested.push({ type, start: b.startDate, end: b.endDate });
    return json({ reportId: `rep-daily-${Date.now()}${requested.length}-${type}` });
  }
  if (url.pathname.startsWith("/reporting/reports/")) {
    const type = url.pathname.split("rep-daily-")[1]?.replace(/^\d+-/, "");
    return json(ready ? { status: "COMPLETED", url: `https://download.example/daily-${type}.json.gz` } : { status: "PENDING" });
  }
  const body: Record<string, unknown[]> = {
    spSearchTerm: searchRows,
    spTargeting: [
      { date: "2026-07-10", campaignId: 71001, adGroupId: 72001, keywordId: 73001, keyword: "ゲーミングpc", matchType: "EXACT",
        impressions: 300, clicks: 6, cost: 480, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
    ],
    spAdvertisedProduct: [
      { date: "2026-07-10", campaignId: 71001, adGroupId: 72001, adId: 74001, advertisedAsin: "B0DAILY001", advertisedSku: "ZB-DAILY-01",
        impressions: 300, clicks: 6, cost: 480, sales14d: 149800, purchases14d: 1, unitsSoldClicks14d: 1, attributedSalesSameSku14d: 0, purchasesSameSku14d: 0 },
    ],
    spPurchasedProduct: [
      { date: "2026-07-10", campaignId: 71001, adGroupId: 72001, keywordId: 73001, matchType: "EXACT", advertisedAsin: "B0DAILY001", advertisedSku: "ZB-DAILY-01",
        purchasedAsin: "B0DAILY002", purchasesOtherSku14d: 1, unitsSoldOtherSku14d: 1, salesOtherSku14d: 149800 },
    ],
  };
  const m = /daily-([A-Za-z]+)\.json\.gz$/.exec(url.pathname);
  if (m) return new Response(gzipSync(Buffer.from(JSON.stringify(body[m[1]] ?? []))));
  return json({}, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  await getPool().query(`UPDATE core.ad_report_requests SET status = 'failed', error = 'テストの後始末', finished_at = now() WHERE status = 'pending'`);
  searchRows = [
    { date: "2026-07-10", campaignId: 71001, adGroupId: 72001, keywordId: 73002, keyword: "close-match", matchType: "TARGETING_EXPRESSION_PREDEFINED",
      searchTerm: "ゲーミングpc rtx5070", impressions: 40, clicks: 3, cost: 240, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
    { date: "2026-07-11", campaignId: 71001, adGroupId: 72001, keywordId: 73002, keyword: "close-match", matchType: "TARGETING_EXPRESSION_PREDEFINED",
      searchTerm: "ゲーミングpc rtx5070", impressions: 50, clicks: 4, cost: 320, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
  ];
});
afterAll(async () => {
  await getPool().end();
});

describe("実績を日ごとの行で残す", () => {
  it("1日1回、きのうまでの14日を種類ごとに頼む（DAILY）。頼めない種類は飛ばして記録", async () => {
    const r = await syncDailyReports(call, { kind: "system" }, "2026-07-15", [], fake);
    expect(requested.map((x) => x.type)).toEqual(["spTargeting", "spSearchTerm", "spAdvertisedProduct", "spPurchasedProduct", "sbTargeting", "sdTargeting"]);
    expect(requested.every((x) => x.start === "2026-07-01" && x.end === "2026-07-14")).toBe(true);
    expect(r).toMatchObject({ requested: 6, pending: 6, unavailable: [{ product: "sb", kind: "search_terms_daily", error: expect.stringContaining("SB の検索語句") }] });
    // 待っている間は、同じ種類をもう頼まない
    const again = await syncDailyReports(call, { kind: "system" }, "2026-07-15", [], fake);
    expect(again).toMatchObject({ requested: 0, pending: 6 });
  });

  it("できたら、その期間の行を入れ替えて残す。次は60日前まで31日ずつさかのぼって頼む", async () => {
    ready = true;
    requested.length = 0;
    const r = await syncDailyReports(call, { kind: "system" }, "2026-07-15", [], fake);
    expect(r).toMatchObject({ downloaded: 6, rows: 5 });
    expect(await query(`SELECT metric_date::text AS d, search_term, clicks, cost::int FROM core.ad_search_term_daily WHERE campaign_id = '71001' ORDER BY metric_date`)).toEqual([
      { d: "2026-07-10", search_term: "ゲーミングpc rtx5070", clicks: 3, cost: 240 },
      { d: "2026-07-11", search_term: "ゲーミングpc rtx5070", clicks: 4, cost: 320 },
    ]);
    expect(await query(`SELECT seller_sku, sales::int, same_sku_sales::int FROM core.ad_product_daily WHERE campaign_id = '71001'`)).toEqual([
      { seller_sku: "ZB-DAILY-01", sales: 149800, same_sku_sales: 0 },
    ]);
    expect(await query(`SELECT advertised_asin, purchased_asin, sales::int FROM core.ad_purchased_daily WHERE campaign_id = '71001'`)).toEqual([
      { advertised_asin: "B0DAILY001", purchased_asin: "B0DAILY002", sales: 149800 },
    ]);
    // 取り直し（さかのぼり）を頼んだ
    expect(requested.filter((x) => x.type === "spSearchTerm")).toEqual([{ type: "spSearchTerm", start: "2026-05-31", end: "2026-06-30" }]);
  });

  it("読み直したら、その期間の行は新しい値で上書きされる（増えない）", async () => {
    searchRows = [
      { date: "2026-07-11", campaignId: 71001, adGroupId: 72001, keywordId: 73002, keyword: "close-match", matchType: "TARGETING_EXPRESSION_PREDEFINED",
        searchTerm: "ゲーミングpc rtx5070", impressions: 50, clicks: 4, cost: 320, sales14d: 149800, purchases14d: 1, unitsSoldClicks14d: 1 },
    ];
    // 次の日：1回目でさかのぼりの分を取り込み、きのうまでの14日（07-02..07-15）を頼む。2回目で取り込む
    requested.length = 0;
    await syncDailyReports(call, { kind: "system" }, "2026-07-16", [], fake);
    expect(requested.filter((x) => x.type === "spSearchTerm")).toEqual([{ type: "spSearchTerm", start: "2026-07-02", end: "2026-07-15" }]);
    await syncDailyReports(call, { kind: "system" }, "2026-07-16", [], fake);
    expect(await query(`SELECT metric_date::text AS d, orders, sales::int FROM core.ad_search_term_daily WHERE campaign_id = '71001' ORDER BY metric_date`)).toEqual([
      { d: "2026-07-11", orders: 1, sales: 149800 },
    ]);
  });
});
