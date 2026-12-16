// キーワード・ターゲットごと、検索語句ごとの実績の読み込み（テスト用 DB。広告 API はまねる。数字・言葉は作ったダミー）
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncDetailReports } from "@/lib/amazon-ads/detail-reports";
import { detailReportRequest, parseDetailReport } from "@/lib/amazon-ads/detail-report-calc";
import { getPool, query } from "@/lib/db";

const call = { accessToken: "Atza|test", clientId: "amzn1.application-oa2-client.test", profileId: "1234567890" };
const requested: string[] = [];
let ready = false;
const spTargeting = [
  { campaignId: 61001, adGroupId: 62001, keywordId: 63001, keyword: "ゲーミングpc", matchType: "EXACT", targeting: "ゲーミングpc", keywordType: "BROAD",
    impressions: 1000, clicks: 40, cost: 2400.4, sales14d: 129800, purchases14d: 1, unitsSoldClicks14d: 1 },
  { campaignId: 61001, adGroupId: 62001, keywordId: 63002, targeting: "close-match", keywordType: "TARGETING_EXPRESSION_PREDEFINED",
    impressions: 500, clicks: 30, cost: 1800, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
  { campaignId: "x", keyword: "壊れた行" },
];
const spSearch = [
  { campaignId: 61001, adGroupId: 62001, keywordId: 63002, targeting: "close-match", matchType: "TARGETING_EXPRESSION_PREDEFINED", searchTerm: "ゲーミングpc rtx5070",
    impressions: 200, clicks: 12, cost: 720, sales14d: 129800, purchases14d: 1, unitsSoldClicks14d: 1 },
  { campaignId: 61001, adGroupId: 62001, keywordId: 63002, keyword: "close-match", matchType: "TARGETING_EXPRESSION_PREDEFINED", searchTerm: "中古 pc",
    impressions: 150, clicks: 15, cost: 900, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
];
const sdTargeting = [
  { campaignId: 64001, adGroupId: 65001, targetingId: 66001, targetingText: "views=(exactProduct lookback=30)", impressions: 3000, clicks: 9, cost: 450, sales: 0, purchases: 0, unitsSold: 0 },
];
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.pathname === "/reporting/reports" && init?.method === "POST") {
    const type = (JSON.parse(String(init.body)) as { configuration: { reportTypeId: string } }).configuration.reportTypeId;
    if (type === "sbSearchTerm") return json({ code: "400", detail: "テスト：SB の検索語句は読めない" }, 400);
    requested.push(type);
    return json({ reportId: `rep-detail-${requested.length}-${type}` });
  }
  if (url.pathname.startsWith("/reporting/reports/")) {
    const type = url.pathname.split("rep-detail-")[1]?.replace(/^\d+-/, "");
    return json(ready ? { status: "COMPLETED", url: `https://download.example/detail-${type}.json.gz` } : { status: "PENDING" });
  }
  const body: Record<string, unknown[]> = { spTargeting, spSearchTerm: spSearch, sdTargeting, sbTargeting: [] };
  const m = /detail-([A-Za-z]+)\.json\.gz$/.exec(url.pathname);
  if (m) return new Response(gzipSync(Buffer.from(JSON.stringify(body[m[1]] ?? []))));
  return json({}, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  // ほかのテストが頼んだままのレポートは、ここでは待たない
  await getPool().query(`UPDATE core.ad_report_requests SET status = 'failed', error = 'テストの後始末', finished_at = now() WHERE status = 'pending'`);
});
afterAll(async () => {
  await getPool().end();
});

describe("キーワード・検索語句のレポートの中身", () => {
  it("14日ぶんをまとめて（SUMMARY）。SP は sales14d、SB・SD は sales の列", () => {
    const sp = detailReportRequest("sp", "search_terms", "2026-12-01", "2026-12-14");
    expect(sp.configuration).toMatchObject({ reportTypeId: "spSearchTerm", groupBy: ["searchTerm"], timeUnit: "SUMMARY" });
    expect(sp.configuration.columns).toContain("sales14d");
    expect(detailReportRequest("sd", "targeting", "2026-12-01", "2026-12-14").configuration.columns).toEqual(expect.arrayContaining(["targetingId", "sales"]));
    expect(() => detailReportRequest("sd", "search_terms", "2026-12-01", "2026-12-14")).toThrow();
  });

  it("行を読む：金額は円の整数、形のおかしい行は数えて捨てる", () => {
    const r = parseDetailReport(spTargeting, "sp", "targeting");
    expect(r.skipped).toBe(1);
    expect(r.rows[0]).toMatchObject({ campaignId: "61001", targetId: "63001", targetText: "ゲーミングpc", matchType: "EXACT", cost: 2400, sales: 129800, orders: 1 });
    expect(r.rows[1]).toMatchObject({ targetText: "close-match", matchType: "TARGETING_EXPRESSION_PREDEFINED" });
  });
});

describe("キーワード・検索語句の読み込み", () => {
  it("1日1回、種類ごとに頼む。頼めない種類は飛ばして記録。キャンペーンを頼めなかった種類（ここでは無し）は頼まない", async () => {
    const r = await syncDetailReports(call, { kind: "system" }, "2026-07-15", [], fake);
    expect(requested).toEqual(["spTargeting", "spSearchTerm", "sbTargeting", "sdTargeting"]);
    expect(r).toMatchObject({ requested: 4, pending: 4, unavailable: [{ product: "sb", kind: "search_terms", error: expect.stringContaining("SB の検索語句") }] });
    const again = await syncDetailReports(call, { kind: "system" }, "2026-07-15", [], fake);
    expect(again).toMatchObject({ requested: 0, pending: 4 });
  });

  it("できたら取り込み、その種類の表を丸ごと入れ替える", async () => {
    ready = true;
    const r = await syncDetailReports(call, { kind: "system" }, "2026-07-15", [], fake);
    expect(r).toMatchObject({ downloaded: 4, rows: 5, skipped: 1 });
    expect(await query(`SELECT target_id, target_text, cost::int, sales::int, period_start::text, period_end::text FROM core.ad_target_stats WHERE campaign_id = '61001' ORDER BY target_id`)).toEqual([
      { target_id: "63001", target_text: "ゲーミングpc", cost: 2400, sales: 129800, period_start: "2026-07-01", period_end: "2026-07-14" },
      { target_id: "63002", target_text: "close-match", cost: 1800, sales: 0, period_start: "2026-07-01", period_end: "2026-07-14" },
    ]);
    expect(await query(`SELECT search_term, clicks, orders FROM core.ad_search_term_stats WHERE campaign_id = '61001' ORDER BY search_term`)).toEqual([
      { search_term: "ゲーミングpc rtx5070", clicks: 12, orders: 1 },
      { search_term: "中古 pc", clicks: 15, orders: 0 },
    ]);
    expect(await query(`SELECT target_id FROM core.ad_target_stats WHERE ad_product = 'sd'`)).toEqual([{ target_id: "66001" }]);
    const { topSearchTerms } = await import("@/lib/amazon-ads/summary");
    const top = await topSearchTerms();
    expect(top.rows.slice(0, 2).map((t) => [t.searchTerm, t.cost, t.acosPct])).toEqual([
      ["中古 pc", 900, null],
      ["ゲーミングpc rtx5070", 720, 0.6],
    ]);
    // 次の日の新しいレポートで入れ替わる
    spTargeting.splice(1, 1);
    ready = false;
    await syncDetailReports(call, { kind: "system" }, "2026-07-16", [], fake);
    ready = true;
    await syncDetailReports(call, { kind: "system" }, "2026-07-16", [], fake);
    expect(await query(`SELECT target_id FROM core.ad_target_stats WHERE campaign_id = '61001'`)).toEqual([{ target_id: "63001" }]);
  });
});
