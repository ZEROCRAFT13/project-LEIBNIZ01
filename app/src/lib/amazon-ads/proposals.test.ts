// 広告の変更案：作る・承認して反映・見送り・古くなる（テスト用 DB。広告 API はまねる。数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { approveProposal, generateProposals, generateProposalsIfDue, listOpenProposals, rejectProposal, setTargetRatioPct } from "@/lib/amazon-ads/proposals";
import { getPool, query } from "@/lib/db";
import { addDays } from "@/lib/fba-restock-calc";
import { todayJst } from "@/lib/format";

// 損益分岐は、機種 R5 の粗利 30,000円・売上 100,000円（税抜）とする → 損益分岐 ACOS 27.3%、目標（80%）21.8%
const profit = { r5: 0 };
vi.mock("@/lib/gross-profit", () => ({
  getMonthProfit: async () => ({ rows: [{ skuId: profit.r5, row: { gross: 30000, revenue: 100000 } }] }),
}));

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 5).toString("base64") })!;
const calls: { url: string; method: string; body: unknown }[] = [];
let failNext = false;
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  calls.push({ url: url.pathname, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null });
  if (url.pathname === "/adsApi/v1/update/campaigns") {
    if (failNext) {
      failNext = false;
      return json({ success: [], error: [{ index: 0, errors: [{ code: "BAD_REQUEST", message: "テストの失敗" }] }] }, 207);
    }
    return json({ success: [{ index: 0, campaign: {} }], error: [] }, 207);
  }
  if (url.pathname === "/sd/campaigns" && init?.method === "PUT") return json([{ code: "SUCCESS", campaignId: 82001 }]);
  return json({}, 404);
}) as unknown as typeof fetch;

// ほかのテスト（実績の最新日など）とぶつからないよう、過去の日を「今日」にする
const NOW = new Date("2026-06-15T03:00:00Z");
const today = todayJst(NOW);
let owner = 0;
let r5 = 0;
let r7 = 0;
const open = async () => (await listOpenProposals()).filter((p) => ["81001", "82001"].includes(p.campaignId));
const stock = (skuId: number, n: number) =>
  getPool().query(`INSERT INTO core.fba_inventory_snapshots (captured_at, sku_id, fulfillable) VALUES (clock_timestamp(), $1, $2)`, [skuId, n]);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  r5 = (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'"))[0].id;
  r7 = (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5070-R7'"))[0].id;
  profit.r5 = r5;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(
    `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES
       ('81001', 'sp', 'テスト R5 オート', 'ENABLED', 1000, now()), ('82001', 'sd', 'テスト R7 SD', 'ENABLED', 2000, now())
     ON CONFLICT (campaign_id) DO NOTHING`,
  );
  await db.query(
    `INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES
       ('81101', '81201', '81001', 'sp', 'ENABLED', '{B0ZBDUMMY1}'), ('82101', '82201', '82001', 'sd', 'ENABLED', '{B0ZBDUMMY2}')
     ON CONFLICT (ad_id) DO NOTHING`,
  );
  // R5：直近7日はほぼ毎日予算切れ、14日で広告費 12,350円・売上 120,000円・注文5件（ACOS 10.3%）
  for (let i = 1; i <= 14; i++) {
    const d = addDays(today, -i);
    await db.query(
      `INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ($1, '81001', 100, 10, $2, $3, $4, $4)`,
      [d, i <= 7 ? 950 : 815, i === 1 ? 120000 : 0, i === 1 ? 5 : 0],
    );
    // R7（SD）：14日で 5,600円・140クリック使って売上なし（要るクリック数100に届く）
    await db.query(`INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ($1, '82001', 100, 10, 400, 0, 0, 0)`, [d]);
  }
  await stock(r5, 4);
  await stock(r7, 3);
});
afterAll(async () => {
  await getPool().end();
});

describe("広告の変更案", () => {
  it("決まりで予算の案を作る：R5 は予算切れで ACOS が目標以下 → 上げる、R7 は売れていない → 下げる", async () => {
    // ほかのテストのキャンペーンの案も一緒に作られるので、件数はこのテストのキャンペーンだけで見る
    await generateProposals({ kind: "system" }, NOW);
    const ps = await open();
    expect(ps.map((p) => [p.campaignId, p.kind, p.currentValue, p.proposedValue, p.status])).toEqual([
      ["81001", "budget", 1000, 1200, "proposed"],
      ["82001", "budget", 2000, 1600, "proposed"],
    ]);
    expect(ps[0].reason).toContain("目標 21.8%");
  });

  it("作り直しても同じ案はそのまま。今日はもう作ったので、1日1回のほうは作らない", async () => {
    const before = (await open()).map((p) => p.id);
    await generateProposals({ kind: "system" }, NOW);
    expect((await open()).map((p) => p.id)).toEqual(before);
    expect(await generateProposalsIfDue(NOW)).toBeNull();
  });

  it("承認して反映：SP は Ads API v1 の update、SD は従来の PUT。写しの予算も変わる。2回は反映しない", async () => {
    const [sp, sd] = await open();
    expect(await approveProposal(owner, sp.id, config, fake)).toEqual({ ok: true, message: "広告に反映しました。" });
    expect(await approveProposal(owner, sd.id, config, fake)).toMatchObject({ ok: true });
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["POST", "/adsApi/v1/update/campaigns"],
      ["PUT", "/sd/campaigns"],
    ]);
    expect(calls[1].body).toEqual([{ campaignId: 82001, budget: 1600 }]);
    expect(await query(`SELECT campaign_id, daily_budget::int FROM core.ad_campaigns WHERE campaign_id IN ('81001','82001') ORDER BY 1`)).toEqual([
      { campaign_id: "81001", daily_budget: 1200 },
      { campaign_id: "82001", daily_budget: 1600 },
    ]);
    expect(await approveProposal(owner, sp.id, config, fake)).toMatchObject({ ok: false });
    const [row] = await query<{ status: string; decided_by: number }>(`SELECT status, decided_by::int FROM core.ad_change_proposals WHERE id = $1`, [sp.id]);
    expect(row).toEqual({ status: "applied", decided_by: owner });
  });

  it("在庫が0台になったら止める案（予算の案より先）。反映に失敗したら失敗として残り、もう一度押せる", async () => {
    await stock(r5, 0);
    await generateProposals({ kind: "system" }, NOW);
    const [pause] = (await open()).filter((p) => p.campaignId === "81001");
    expect(pause).toMatchObject({ kind: "pause", status: "proposed" });
    expect(pause.reason).toContain("ZB-G5060-R5 0台");
    failNext = true;
    expect(await approveProposal(owner, pause.id, config, fake)).toEqual({ ok: false, message: "反映できませんでした：テストの失敗" });
    expect((await open()).find((p) => p.id === pause.id)).toMatchObject({ status: "failed", error: "テストの失敗" });
    expect(await approveProposal(owner, pause.id, config, fake)).toMatchObject({ ok: true });
    expect(await query(`SELECT state FROM core.ad_campaigns WHERE campaign_id = '81001'`)).toEqual([{ state: "PAUSED" }]);
  });

  it("このシステムが在庫切れで止めたものは、在庫が戻ったら再開の案。設定が変わっていたら反映せず古くなったにする", async () => {
    await stock(r5, 2);
    await generateProposals({ kind: "system" }, NOW);
    const [resume] = (await open()).filter((p) => p.campaignId === "81001");
    expect(resume).toMatchObject({ kind: "resume" });
    // 代表がセラーセントラルで先に再開していた（写しが ENABLED になった）
    await getPool().query(`UPDATE core.ad_campaigns SET state = 'ENABLED' WHERE campaign_id = '81001'`);
    const n = calls.length;
    expect((await approveProposal(owner, resume.id, config, fake)).ok).toBe(false);
    expect(calls.length).toBe(n);
    expect(await query(`SELECT status FROM core.ad_change_proposals WHERE id = $1`, [resume.id])).toEqual([{ status: "expired" }]);
  });

  it("見送りは反映しない。決まった案は書き換えられない。目標の割合は設定で変えられる", async () => {
    await getPool().query(`UPDATE core.ad_campaigns SET daily_budget = 3000 WHERE campaign_id = '82001'`);
    await generateProposals({ kind: "system" }, NOW);
    const [sd] = (await open()).filter((p) => p.campaignId === "82001");
    const n = calls.length;
    expect(await rejectProposal(owner, sd.id)).toEqual({ ok: true, message: "見送りました。" });
    expect(calls.length).toBe(n);
    await expect(getPool().query(`UPDATE core.ad_change_proposals SET status = 'proposed', decided_by = NULL, decided_at = NULL WHERE id = $1`, [sd.id])).rejects.toThrow(/決まった広告の変更案/);
    expect(await setTargetRatioPct({ kind: "user", userId: owner }, 5)).toMatchObject({ ok: false });
    expect(await setTargetRatioPct({ kind: "user", userId: owner }, 70)).toMatchObject({ ok: true });
    expect(await query(`SELECT value FROM core.settings WHERE key = 'ads_target_acos_ratio_pct'`)).toEqual([{ value: 70 }]);
  });
});
