// Amazon 広告の実績の読み込み（テスト用 DB。Amazon の窓口はまねる。数字は作ったダミー）
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { getAdsConnection, saveAdsConnection } from "@/lib/amazon-ads/connection";
import { adCampaignsForMonth, adLatestDate, adMonths } from "@/lib/amazon-ads/summary";
import { syncAds } from "@/lib/amazon-ads/sync";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 3).toString("base64") })!;
let owner: number;

let reportState: "PENDING" | "COMPLETED" | "FAILURE" = "PENDING";
let tokenStatus = 200;
let reportNo = 0;
const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
const rows = [
  { date: "2026-12-01", campaignId: 9001, campaignName: "テスト 自動", campaignStatus: "ENABLED", campaignBudgetAmount: 3000, impressions: 5000, clicks: 50, cost: 4000.4, sales14d: 129800, purchases14d: 1, unitsSoldClicks14d: 1 },
  { date: "2026-12-02", campaignId: 9001, campaignName: "テスト 自動", campaignStatus: "ENABLED", campaignBudgetAmount: 3000, impressions: 5000, clicks: 50, cost: 6000, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
  { date: "2026-12-02", campaignId: 9002, campaignName: "テスト 手動", campaignStatus: "PAUSED", campaignBudgetAmount: 1000, impressions: 1000, clicks: 10, cost: 2000, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
];
const fakeAmazon = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
  calls.push({ url, method: init?.method ?? "GET", headers, body: init?.body ? String(init.body) : null });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url === "https://api.amazon.co.jp/auth/o2/token") return tokenStatus === 200 ? json({ access_token: "Atza|test" }) : json({ error: "invalid_grant" }, tokenStatus);
  if (url === "https://advertising-api-fe.amazon.com/reporting/reports" && init?.method === "POST") {
    reportNo += 1;
    return json({ reportId: `rep-0000-000${reportNo}`, status: "PENDING" });
  }
  if (url.startsWith("https://advertising-api-fe.amazon.com/reporting/reports/")) {
    return json(reportState === "COMPLETED" ? { status: "COMPLETED", url: "https://download.example/report.json.gz" } : reportState === "FAILURE" ? { status: "FAILURE", failureReason: "テストの失敗" } : { status: "PENDING" });
  }
  if (url === "https://download.example/report.json.gz") return new Response(gzipSync(Buffer.from(JSON.stringify(rows))));
  return json({}, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
});
afterAll(async () => {
  await getPool().end();
});

describe("Amazon 広告の実績の読み込み", () => {
  it("トークンは暗号化して保存する（そのまま入っていない）", async () => {
    expect(await getAdsConnection()).toMatchObject({ profileId: "1234567890", accountName: "テストストア", status: "active" });
    const [t] = await query<{ enc: string }>(`SELECT refresh_token_enc AS enc FROM auth.ads_tokens`);
    expect(t.enc).not.toContain("refresh-dummy");
  });

  it("1回目はきのうまでの14日ぶんを頼む。できるまでは待ち、頼み直さない", async () => {
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toEqual({
      ok: true,
      summary: { downloaded: 0, rows: 0, skipped: 0, requested: true, pending: 1 },
    });
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/reporting/reports"))!;
    expect(post.headers).toMatchObject({
      Authorization: "Bearer Atza|test",
      "Amazon-Advertising-API-ClientId": "amzn1.application-oa2-client.test",
      "Amazon-Advertising-API-Scope": "1234567890",
      "Content-Type": "application/vnd.createasyncreportrequest.v3+json",
    });
    expect(JSON.parse(String(post.body))).toMatchObject({ startDate: "2026-11-27", endDate: "2026-12-10" });
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toEqual({
      ok: true,
      summary: { downloaded: 0, rows: 0, skipped: 0, requested: false, pending: 1 },
    });
  });

  it("できたら取り込み（金額は円の整数）、次のレポートを頼む。取りに行くときは広告 API の鍵を付けない。同じ日は上書き", async () => {
    reportState = "COMPLETED";
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toEqual({
      ok: true,
      summary: { downloaded: 1, rows: 3, skipped: 0, requested: true, pending: 1 },
    });
    const download = calls.find((c) => c.url.startsWith("https://download.example/"))!;
    expect(download.headers.Authorization).toBeUndefined();
    expect(await adLatestDate()).toBe("2026-12-02");
    expect(await adMonths(["2026-12"])).toEqual([{ month: "2026-12", impressions: 11000, clicks: 110, cost: 12000, sales: 129800, orders: 1, units: 1 }]);
    const camps = await adCampaignsForMonth("2026-12");
    expect(camps.map((c) => [c.name, c.state, c.dailyBudget, c.cost, c.sales, c.acosPct, c.roas])).toEqual([
      ["テスト 自動", "ENABLED", 3000, 10000, 129800, 7.7, 12.98],
      ["テスト 手動", "PAUSED", 1000, 2000, 0, null, 0],
    ]);
    // もう一度同じ範囲を取り込んでも、二重にならない
    await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon);
    expect((await adMonths(["2026-12"]))[0].cost).toBe(12000);
  });

  it("レポートが失敗したら記録して頼み直す。トークンが無効なら「つなぎ直しが要る」にして ToDo（代表）", async () => {
    reportState = "FAILURE";
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toMatchObject({ ok: true, summary: { requested: true } });
    const [failed] = await query<{ error: string }>(`SELECT error FROM core.ad_report_requests WHERE status = 'failed' ORDER BY id DESC LIMIT 1`);
    expect(failed.error).toBe("テストの失敗");

    tokenStatus = 400;
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toMatchObject({ ok: false, needsReauth: true });
    expect(await getAdsConnection()).toMatchObject({ status: "needs_reauth" });
    const [todo] = await query<{ status: string; role_code: string }>(`SELECT status, role_code FROM core.tasks WHERE source_ref = 'sync:amazon-ads' ORDER BY id DESC LIMIT 1`);
    expect(todo).toEqual({ status: "todo", role_code: "ceo" });
    // エラーの文やログにトークンを出さない
    const [run] = await query<{ error: string }>(`SELECT error FROM core.integration_runs WHERE kind = 'amazon_ads' ORDER BY id DESC LIMIT 1`);
    expect(run.error).not.toMatch(/Atz[ar]\|/);
  });
});
