// 広告の運用：代表が画面でキャンペーンを直す（テスト用 DB。広告 API はまねる。名前・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { budgetCapStatus, setBudgetCap } from "@/lib/amazon-ads/cap";
import { changeCampaign, listCampaignListings, listCampaigns } from "@/lib/amazon-ads/campaigns";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { listOpenProposals, listRecentDecisions } from "@/lib/amazon-ads/proposals";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 9).toString("base64") })!;
const calls: { path: string; method: string; body: unknown }[] = [];
let failNext = false;
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  calls.push({ path: url.pathname, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
  if (url.pathname === "/adsApi/v1/update/campaigns" || url.pathname === "/adsApi/v1/delete/campaigns") {
    if (failNext) {
      failNext = false;
      return json({ success: [], error: [{ index: 0, errors: [{ code: "BAD_REQUEST", message: "テストの失敗" }] }] }, 207);
    }
    return json({ success: [{ index: 0 }], error: [] }, 207);
  }
  if (url.pathname === "/sd/campaigns" && init?.method === "PUT") return json([{ code: "SUCCESS" }]);
  if (url.pathname.endsWith("/campaigns/budget/usage")) {
    const ids = (JSON.parse(String(init?.body)).campaignIds as string[]) ?? [];
    if (url.pathname.startsWith("/sb/")) return json({ message: "テストの失敗" }, 500);
    return json({ success: ids.map((campaignId, index) => ({ campaignId, index, budget: campaignId === USAGE_SP ? 2000 : 1000, budgetUsagePercent: 25.5 })), error: [] }, 207);
  }
  return json({}, 404);
}) as unknown as typeof fetch;

let owner = 0;
const SP = "9100001";
const SD = "9100002";
const USAGE_SP = "9100003";
const USAGE_SB = "9100004";
const USAGE_SD = "9100005";
const row = async (id: string) => (await query<{ name: string; state: string; daily_budget: number }>(`SELECT name, state, daily_budget::int AS daily_budget FROM core.ad_campaigns WHERE campaign_id = $1`, [id]))[0];

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
  await getPool().query(
    `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting) VALUES
       ($1, 'sp', 'テスト 古いオート', 'ENABLED', 1500, 'auto'), ($2, 'sd', 'テスト SD', 'PAUSED', 800, NULL)
     ON CONFLICT (campaign_id) DO NOTHING`,
    [SP, SD],
  );
  await setBudgetCap(owner, 1_000_000);
});
afterAll(async () => {
  await setBudgetCap(owner, 1_000_000);
  await getPool().end();
});

describe("キャンペーンで広告している出品", () => {
  it("広告の写しから。セラー SKU が合う出品だけ。ひもづいていない ASIN は出品なし。アーカイブは除く", async () => {
    await getPool().query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state) VALUES ('91000019', $1, 'sp', 'テスト', 'ENABLED') ON CONFLICT DO NOTHING`, [SP]);
    await getPool().query(
      `INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins, seller_skus) VALUES
         ('91000011', '91000019', $1, 'sp', 'ENABLED', '{B0ZBDUMMY1}', '{ZB-G5060-R5-FBA}'), ('91000012', '91000019', $1, 'sp', 'PAUSED', '{B0NOTLINKD}', '{NOT-LINKED}'),
         ('91000013', '91000019', $1, 'sp', 'ARCHIVED', '{B0ARCHIVED}', '{OLD}')`,
      [SP],
    );
    const got = (await listCampaignListings()).get(SP);
    expect(got).toEqual([
      { listingId: expect.any(Number), asin: "B0ZBDUMMY1", skuCode: "ZB-G5060-R5", skuName: expect.any(String) },
      { listingId: null, asin: "B0NOTLINKD", skuCode: null, skuName: null },
    ]);
  });
});

describe("キャンペーンを画面で直す", () => {
  it("一覧：アーカイブ以外。配信中が先。オート・マニュアルがわかる", async () => {
    const list = (await listCampaigns()).filter((c) => [SP, SD].includes(c.campaignId));
    expect(list.map((c) => [c.campaignId, c.state, c.targeting])).toEqual([
      [SP, "ENABLED", "auto"],
      [SD, "PAUSED", null],
    ]);
  });

  it("名前を変える：v1 の update で name。写しも変わり、代表の変更として残る（案の一覧には出ない）", async () => {
    calls.length = 0;
    expect(await changeCampaign(owner, SP, { kind: "rename", name: "  テスト  新しい名前 " }, config, fake)).toEqual({ ok: true, message: "名前を変えました。" });
    expect(calls).toEqual([{ path: "/adsApi/v1/update/campaigns", method: "POST", body: { campaigns: [{ campaignId: SP, name: "テスト 新しい名前" }] } }]);
    expect((await row(SP)).name).toBe("テスト 新しい名前");
    const rec = (await listRecentDecisions(50)).find((p) => p.campaignId === SP && p.kind === "rename")!;
    expect(rec).toMatchObject({ origin: "manual", status: "applied", newName: "テスト 新しい名前" });
    expect((await listOpenProposals()).some((p) => p.campaignId === SP)).toBe(false);
    expect(await changeCampaign(owner, SP, { kind: "rename", name: "テスト 新しい名前" }, config, fake)).toMatchObject({ ok: false, message: "名前が今と同じです。" });
    expect(await changeCampaign(owner, SP, { kind: "rename", name: "x".repeat(129) }, config, fake)).toMatchObject({ ok: false });
  });

  it("1日の予算：上げるときは広告の1日の上限を超えない。失敗したら写しは変えずに失敗として残す", async () => {
    const cs = await budgetCapStatus();
    await setBudgetCap(owner, cs.used + 500);
    calls.length = 0;
    expect(await changeCampaign(owner, SP, { kind: "budget", value: "2,100" }, config, fake)).toMatchObject({ ok: false, message: expect.stringContaining("上限") });
    expect(calls).toEqual([]); // 広告 API には送らない
    expect(await changeCampaign(owner, SP, { kind: "budget", value: "2000" }, config, fake)).toMatchObject({ ok: true });
    expect(calls[0].body).toEqual({
      campaigns: [{ campaignId: SP, budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: 2000 } } } }] }],
    });
    expect((await row(SP)).daily_budget).toBe(2000);
    failNext = true;
    expect(await changeCampaign(owner, SP, { kind: "budget", value: "1000" }, config, fake)).toMatchObject({ ok: false, message: expect.stringContaining("テストの失敗") });
    expect((await row(SP)).daily_budget).toBe(2000);
    const failed = (await listRecentDecisions(50)).find((p) => p.campaignId === SP && p.status === "failed")!;
    expect(failed).toMatchObject({ origin: "manual", kind: "budget", currentValue: 2000, proposedValue: 1000, error: "テストの失敗" });
    expect(await changeCampaign(owner, SP, { kind: "budget", value: "50" }, config, fake)).toMatchObject({ ok: false });
    await setBudgetCap(owner, 1_000_000);
  });

  it("停止・再開：状態に合うものだけ。SD は従来の PUT", async () => {
    expect(await changeCampaign(owner, SP, { kind: "resume" }, config, fake)).toMatchObject({ ok: false });
    expect(await changeCampaign(owner, SP, { kind: "pause" }, config, fake)).toMatchObject({ ok: true });
    expect((await row(SP)).state).toBe("PAUSED");
    calls.length = 0;
    expect(await changeCampaign(owner, SD, { kind: "resume" }, config, fake)).toMatchObject({ ok: true });
    expect(calls[0]).toEqual({ path: "/sd/campaigns", method: "PUT", body: [{ campaignId: 9100002, state: "enabled" }] });
  });

  it("削除：SP は v1 の delete、SD は state を archived に。一覧から消え、もう変えられない", async () => {
    calls.length = 0;
    expect(await changeCampaign(owner, SP, { kind: "archive" }, config, fake)).toMatchObject({ ok: true });
    expect(await changeCampaign(owner, SD, { kind: "archive" }, config, fake)).toMatchObject({ ok: true });
    expect(calls).toEqual([
      { path: "/adsApi/v1/delete/campaigns", method: "POST", body: { campaignIds: [SP] } },
      { path: "/sd/campaigns", method: "PUT", body: [{ campaignId: 9100002, state: "archived" }] },
    ]);
    expect((await listCampaigns()).some((c) => [SP, SD].includes(c.campaignId))).toBe(false);
    expect(await changeCampaign(owner, SP, { kind: "rename", name: "x" }, config, fake)).toMatchObject({ ok: false, message: "削除したキャンペーンは変えられません。" });
    expect(await changeCampaign(owner, "9199999", { kind: "pause" }, config, fake)).toMatchObject({ ok: false, message: "そのキャンペーンはありません。" });
  });

  it("今日の使った額：今日（日本時間）に読んだ使い具合 × 予算。昨日の分は使わない。「今の使い具合を読む」は SP・SB・SD を読み、読めない種類は伝える", async () => {
    const { readBudgetUsageNow } = await import("@/lib/amazon-ads/pacing");
    await getPool().query(
      `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting) VALUES
         ($1, 'sp', 'テスト 使い具合 SP', 'ENABLED', 2000, 'manual'), ($2, 'sb', 'テスト 使い具合 SB', 'ENABLED', 900, NULL),
         ($3, 'sd', 'テスト 使い具合 SD', 'ENABLED', 700, NULL)
       ON CONFLICT (campaign_id) DO NOTHING`,
      [USAGE_SP, USAGE_SB, USAGE_SD],
    );
    const now = new Date("2026-12-17T05:30:00Z"); // 日本時間 14:30
    // 昨日（日本時間）の値は今日の額にしない
    await getPool().query(`INSERT INTO core.ad_budget_usage (campaign_id, captured_at, usage_pct, budget) VALUES ($1, '2026-12-16T14:30:00Z', 90, 2000)`, [USAGE_SP]);
    let c = (await listCampaigns(now)).find((x) => x.campaignId === USAGE_SP)!;
    expect(c).toMatchObject({ todayUsagePct: null, todaySpend: null });
    calls.length = 0;
    const r = await readBudgetUsageNow(owner, config, fake, now);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("SB は読めませんでした") });
    expect(calls.map((x) => x.path)).toEqual(expect.arrayContaining(["/sp/campaigns/budget/usage", "/sb/campaigns/budget/usage", "/sd/campaigns/budget/usage"]));
    c = (await listCampaigns(now)).find((x) => x.campaignId === USAGE_SP)!;
    expect(c).toMatchObject({ todayUsagePct: 25.5, todaySpend: 510 }); // 2,000円 × 25.5%
    expect((await listCampaigns(now)).find((x) => x.campaignId === USAGE_SB)!.todaySpend).toBeNull();
    expect(await readBudgetUsageNow(owner, null, fake, now)).toMatchObject({ ok: false });
  });
});

