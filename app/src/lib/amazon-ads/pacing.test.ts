// 広告の自動運用（テスト用 DB。広告 API はまねる。キャンペーン・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { setBudgetCap } from "@/lib/amazon-ads/cap";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { pacingView, runAdsHourly, startPacing, stopPacing } from "@/lib/amazon-ads/pacing";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64") })!;
let owner = 0;
let usagePct = 30;
let updates: { targetId: string; bid: number }[][] = [];
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  if (url.pathname === "/sp/campaigns/budget/usage") {
    return json({ success: (body.campaignIds as string[]).map((id, index) => ({ campaignId: id, budgetUsagePercent: id === "97001" ? usagePct : 10, budget: 1000, index })), error: [] });
  }
  if (url.pathname === "/adsApi/v1/update/targets") {
    const ts = (body.targets as { targetId: string; bid: { bid: number } }[]).map((t) => ({ targetId: t.targetId, bid: t.bid.bid }));
    updates.push(ts);
    return json({ success: ts.map((t, index) => ({ index, target: { targetId: t.targetId } })), error: [] }, 207);
  }
  return json({}, 404);
}) as unknown as typeof fetch;

// 2030年（ほかのテストの実績がない日）の日本時間 20:00 と 3:00
const at20 = new Date("2030-01-15T11:00:00Z");
const at03 = new Date("2030-01-15T18:00:00Z");

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
  await setBudgetCap(owner, 1_000_000);
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('97001', 'sp', 'テスト 自動運用', 'ENABLED', 1000, now())`);
  await db.query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ('97101', '97001', 'sp', 'g', 'ENABLED', 40)`);
  await db.query(
    `INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, negative, match_type, expression, state, bid) VALUES
       ('97201', '97001', '97101', 'sp', 'ad_group', 'keyword', false, 'EXACT', 'ゲーミングpc', 'ENABLED', 60),
       ('97202', '97001', '97101', 'sp', 'ad_group', 'theme', false, 'KEYWORDS_CLOSE_MATCH', 'KEYWORDS_CLOSE_MATCH', 'ENABLED', NULL),
       ('97203', '97001', '97101', 'sp', 'ad_group', 'keyword', true, 'EXACT', '除外の語', 'ENABLED', NULL)`,
  );
});
afterAll(async () => {
  await getPool().end();
});

describe("広告の自動運用", () => {
  it("ルールがなくても、予算の使い具合は毎時読んで残す。入札は変えない", async () => {
    updates = [];
    const r = await runAdsHourly(config, fake, new Date("2030-01-15T02:00:00Z"));
    expect(r.ok).toBe(true);
    expect(r.summary.usageRead).toBeGreaterThanOrEqual(1);
    expect(updates).toHaveLength(0);
    const [u] = await query<{ usage_pct: string }>(`SELECT usage_pct FROM core.ad_budget_usage WHERE campaign_id = '97001' ORDER BY captured_at DESC LIMIT 1`);
    expect(Number(u.usage_pct)).toBe(30);
  });

  it("承認したルールで、夜に余っていれば上げ（上限150%）、深夜は絞る（50%）。除外のキーワードは触らない。同じなら呼ばない", async () => {
    expect(await startPacing(owner, { peakStart: 17, peakEnd: 23, minPct: 50, maxPct: 150, campaignIds: ["97001"] }, at20)).toMatchObject({ ok: true });
    updates = [];
    usagePct = 30; // 20時の目安 63% より 33 少ない → 130 + 20 = 150%
    await runAdsHourly(config, fake, at20);
    expect(updates).toEqual([[{ targetId: "97201", bid: 90 }, { targetId: "97202", bid: 60 }]]);
    const [log] = await query<{ multiplier_pct: number; targets_changed: number; reason: string; ok: boolean }>(
      `SELECT multiplier_pct, targets_changed, reason, ok FROM core.ad_auto_changes WHERE campaign_id = '97001' ORDER BY id DESC LIMIT 1`,
    );
    expect(log).toMatchObject({ multiplier_pct: 150, targets_changed: 2, ok: true, reason: expect.stringContaining("余っているので上げる") });
    // 同じ割合なら Amazon を呼ばない
    updates = [];
    await runAdsHourly(config, fake, new Date("2030-01-15T11:05:00Z"));
    expect(updates).toHaveLength(0);
    // 深夜：基本（60・40）の 50%
    usagePct = 80;
    await runAdsHourly(config, fake, at03);
    expect(updates).toEqual([[{ targetId: "97201", bid: 30 }, { targetId: "97202", bid: 20 }]]);
    const v = await pacingView(at03);
    expect(v.rule).toMatchObject({ peakStart: 17, peakEnd: 23, minPct: 50, maxPct: 150 });
    expect(v.campaigns[0]).toMatchObject({ campaignId: "97001", lastPct: 50 });
  });

  it("自動運用のキャンペーンには入札の変更案を出さない。止めると入札を基本に戻す", async () => {
    updates = [];
    const r = await stopPacing(owner, config, fake, at03);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("2/2") });
    expect(updates).toEqual([[{ targetId: "97201", bid: 60 }, { targetId: "97202", bid: 40 }]]);
    expect((await pacingView()).rule).toBeNull();
    updates = [];
    await runAdsHourly(config, fake, at20);
    expect(updates).toHaveLength(0); // 止めたら変えない
  });
});
