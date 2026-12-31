// Amazon 広告の実績の読み込み（テスト用 DB。Amazon の窓口はまねる。数字は作ったダミー）
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { getAdsConnection, saveAdsConnection } from "@/lib/amazon-ads/connection";
import { adCampaignsForMonth, adLatestDate, adMonths, adsUnavailable } from "@/lib/amazon-ads/summary";
import { syncAds } from "@/lib/amazon-ads/sync";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 3).toString("base64") })!;
let owner: number;

let reportState: "PENDING" | "COMPLETED" | "FAILURE" = "PENDING";
let tokenStatus = 200;
let reportNo = 0;
const reportProduct: Record<string, string> = {};
const calls: { url: string; method: string; headers: Record<string, string>; body: unknown }[] = [];
const rows = [
  { date: "2026-12-01", campaignId: 9001, campaignName: "テスト 自動", campaignStatus: "ENABLED", campaignBudgetAmount: 3000, impressions: 5000, clicks: 50, cost: 4000.4, sales14d: 129800, purchases14d: 1, unitsSoldClicks14d: 1 },
  { date: "2026-12-02", campaignId: 9001, campaignName: "テスト 自動", campaignStatus: "ENABLED", campaignBudgetAmount: 3000, impressions: 5000, clicks: 50, cost: 6000, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
  { date: "2026-12-02", campaignId: 9002, campaignName: "テスト 手動", campaignStatus: "PAUSED", campaignBudgetAmount: 1000, impressions: 1000, clicks: 10, cost: 2000, sales14d: 0, purchases14d: 0, unitsSoldClicks14d: 0 },
];
// SD は売上などの列の名前が SP とちがう（sales・purchases・unitsSold）
const sdRows = [
  { date: "2026-12-02", campaignId: 9101, campaignName: "テスト SD", campaignStatus: "enabled", campaignBudgetAmount: 2000, impressions: 2000, clicks: 20, cost: 3000, sales: 59800, purchases: 1, unitsSold: 1 },
];
const fakeAmazon = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
  calls.push({ url, method: init?.method ?? "GET", headers, body: init?.body ? String(init.body) : null });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url === "https://api.amazon.co.jp/auth/o2/token") return tokenStatus === 200 ? json({ access_token: "Atza|test" }) : json({ error: "invalid_grant" }, tokenStatus);
  if (url === "https://advertising-api-fe.amazon.com/reporting/reports" && init?.method === "POST") {
    const type = (JSON.parse(String(init.body)) as { configuration: { reportTypeId: string } }).configuration.reportTypeId;
    // SB はこのアカウントでは使えない（ブランド登録がない）とする
    if (type === "sbCampaigns") return json({ code: "400", detail: "Sponsored Brands is not available for this profile" }, 400);
    reportNo += 1;
    const id = `rep-0000-${String(reportNo).padStart(4, "0")}`;
    reportProduct[id] = type;
    return json({ reportId: id, status: "PENDING" });
  }
  if (url.startsWith("https://advertising-api-fe.amazon.com/reporting/reports/")) {
    const type = reportProduct[url.split("/").pop()!];
    return json(
      reportState === "COMPLETED"
        ? { status: "COMPLETED", url: `https://download.example/${type}.json.gz` }
        : reportState === "FAILURE"
          ? { status: "FAILURE", failureReason: "テストの失敗" }
          : { status: "PENDING" },
    );
  }
  if (url === "https://download.example/spCampaigns.json.gz") return new Response(gzipSync(Buffer.from(JSON.stringify(rows))));
  if (url === "https://download.example/sdCampaigns.json.gz") return new Response(gzipSync(Buffer.from(JSON.stringify(sdRows))));
  // キーワード・検索語句のレポート（ここでは空。中身は detail-reports.test.ts で確かめる）
  if (url.startsWith("https://download.example/")) return new Response(gzipSync(Buffer.from("[]")));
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

  it("1回目はきのうまでの14日ぶんを SP・SB・SD ごとに頼む。SB が使えなければ飛ばして記録。できるまでは待ち、頼み直さない", async () => {
    const sbNo = { product: "sb", error: "広告 API が 400 を返しました（Sponsored Brands is not available for this profile）。" };
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toMatchObject({
      ok: true,
      summary: { downloaded: 0, rows: 0, skipped: 0, requested: true, pending: 2, unavailable: [sbNo] },
    });
    expect((await adsUnavailable()).filter((u) => u.what === "実績")).toEqual([{ ...sbNo, what: "実績" }]);
    const types = calls.filter((c) => c.method === "POST" && c.url.endsWith("/reporting/reports")).map((c) => JSON.parse(String(c.body)).configuration.reportTypeId);
    // キャンペーンのあとに、キーワード・検索語句（SB はキャンペーンを頼めなかったので飛ばす）
    expect(types).toEqual([
      "spCampaigns", "sbCampaigns", "sdCampaigns", "spTargeting", "spSearchTerm", "sdTargeting",
      // 日ごとの行のレポート（中身は daily-reports.test.ts で確かめる）
      "spTargeting", "spSearchTerm", "spAdvertisedProduct", "spPurchasedProduct", "sdTargeting",
    ]);
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/reporting/reports"))!;
    expect(post.headers).toMatchObject({
      Authorization: "Bearer Atza|test",
      "Amazon-Advertising-API-ClientId": "amzn1.application-oa2-client.test",
      "Amazon-Advertising-API-Scope": "1234567890",
      "Content-Type": "application/vnd.createasyncreportrequest.v3+json",
    });
    expect(JSON.parse(String(post.body))).toMatchObject({ startDate: "2026-11-27", endDate: "2026-12-10" });
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toMatchObject({
      ok: true,
      summary: { downloaded: 0, rows: 0, skipped: 0, requested: false, pending: 2, unavailable: [sbNo] },
    });
  });

  it("できたら取り込み（金額は円の整数。SD は SD の列で読む）、次のレポートを頼む。取りに行くときは広告 API の鍵を付けない。同じ日は上書き", async () => {
    reportState = "COMPLETED";
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toMatchObject({
      ok: true,
      summary: { downloaded: 2, rows: 4, skipped: 0, requested: true, pending: 2 },
    });
    const download = calls.find((c) => c.url.startsWith("https://download.example/"))!;
    expect(download.headers.Authorization).toBeUndefined();
    expect(await adLatestDate()).toBe("2026-12-02");
    expect(await adMonths(["2026-12"])).toEqual([{ month: "2026-12", impressions: 13000, clicks: 130, cost: 15000, sales: 189600, orders: 2, units: 2 }]);
    const camps = await adCampaignsForMonth("2026-12");
    expect(camps.map((c) => [c.name, c.adProduct, c.state, c.dailyBudget, c.cost, c.sales, c.acosPct, c.roas])).toEqual([
      ["テスト 自動", "sp", "ENABLED", 3000, 10000, 129800, 7.7, 12.98],
      ["テスト SD", "sd", "enabled", 2000, 3000, 59800, 5, 19.93],
      ["テスト 手動", "sp", "PAUSED", 1000, 2000, 0, null, 0],
    ]);
    // もう一度同じ範囲を取り込んでも、二重にならない
    await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon);
    expect((await adMonths(["2026-12"]))[0].cost).toBe(15000);
  });

  it("止めた・予算を変えたあとに古いレポートを取り込んでも、状態・予算・名前は戻さない。実績は入れる", async () => {
    const get = async () =>
      (await query<{ id: string; name: string; state: string; budget: number }>(`SELECT campaign_id AS id, name, state, daily_budget::int AS budget FROM core.ad_campaigns WHERE campaign_id IN ('9001', '9002') ORDER BY 1`)).map((r) => ({ ...r }));
    const before = await get();
    // 9001 は広告の中身を読めている（synced_at がある）。9002 は読めていないので、レポートの値を使う
    await getPool().query(`UPDATE core.ad_campaigns SET name = '新しい名前', state = 'PAUSED', daily_budget = 500, synced_at = now() WHERE campaign_id = '9001'`);
    await getPool().query(`UPDATE core.ad_campaigns SET state = 'ENABLED', daily_budget = 700 WHERE campaign_id = '9002'`);
    await getPool().query(`UPDATE core.ad_campaign_daily SET clicks = 0 WHERE campaign_id = '9001'`);
    reportState = "COMPLETED";
    expect(await syncAds(config, { kind: "system" }, "scheduled", "2026-12-11", fakeAmazon)).toMatchObject({ ok: true, summary: { downloaded: 2 } });
    expect(await get()).toEqual([
      { id: "9001", name: "新しい名前", state: "PAUSED", budget: 500 },
      { id: "9002", name: "テスト 手動", state: "PAUSED", budget: 1000 },
    ]);
    expect((await query<{ clicks: number }>(`SELECT clicks::int AS clicks FROM core.ad_campaign_daily WHERE campaign_id = '9001'`)).map((r) => r.clicks)).toEqual([50, 50]);
    await getPool().query(`UPDATE core.ad_campaigns SET name = $1, state = $2, daily_budget = $3, synced_at = NULL WHERE campaign_id = '9001'`, [before[0].name, before[0].state, before[0].budget]);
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
