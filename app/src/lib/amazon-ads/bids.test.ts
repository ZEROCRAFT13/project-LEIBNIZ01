// 広告の運用：代表が画面で入札を変える（テスト用 DB。広告 API はまねる。名前・数字は作ったダミー）
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { changeBids, listCampaignBids } from "@/lib/amazon-ads/bids";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 9).toString("base64") })!;
const calls: { path: string; body: unknown }[] = [];
let reject: string[] = [];
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  const body = JSON.parse(String(init?.body));
  calls.push({ path: url.pathname, body });
  if (url.pathname === "/sd/targets") return json((body as unknown[]).map(() => ({ code: "SUCCESS" })), 207);
  const ids = (body.targets as { targetId: string }[]).map((t) => t.targetId);
  return json(
    {
      success: ids.flatMap((id, index) => (reject.includes(id) ? [] : [{ index }])),
      error: ids.flatMap((id, index) => (reject.includes(id) ? [{ index, errors: [{ code: "BAD_REQUEST", message: "テストの失敗" }] }] : [])),
    },
    207,
  );
}) as unknown as typeof fetch;

let owner: number;
const bidOf = async (id: string) => (await query<{ bid: number | null }>(`SELECT bid::int AS bid FROM core.ad_targets WHERE target_id = $1`, [id]))[0].bid;
const records = (campaignId: string) =>
  query<{ status: string; cur: number; next: number; target_id: string | null; ids: string[]; origin: string; decided_by: number }>(
    `SELECT status, current_value AS cur, proposed_value AS next, target_id, basis->'targetIds' AS ids, origin, decided_by::int AS decided_by FROM core.ad_change_proposals WHERE campaign_id = $1 AND kind = 'bid' ORDER BY id`,
    [campaignId],
  );

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id::int AS id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES
    ('96001', 'sp', 'テスト 入札', 'ENABLED', 500, now()), ('96002', 'sd', 'テスト 入札SD', 'ENABLED', 500, now()), ('96003', 'sp', 'テスト 入札 自動運用', 'ENABLED', 500, now())`);
  await db.query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES
    ('96101', '96001', 'sp', 'g', 'ENABLED', 40), ('96102', '96002', 'sd', 'g', 'ENABLED', 30), ('96103', '96003', 'sp', 'g', 'ENABLED', 60)`);
  await db.query(`INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, negative, match_type, expression, state, bid) VALUES
    ('96201', '96001', '96101', 'sp', 'ad_group', 'theme', false, 'KEYWORDS_CLOSE_MATCH', 'KEYWORDS_CLOSE_MATCH', 'ENABLED', NULL),
    ('96202', '96001', '96101', 'sp', 'ad_group', 'keyword', false, 'EXACT', 'テスト 語', 'ENABLED', 50),
    ('96203', '96001', '96101', 'sp', 'ad_group', 'keyword', true, 'EXACT', 'テスト 除外', 'ENABLED', NULL),
    ('96204', '96001', '96101', 'sp', 'ad_group', 'keyword', false, 'EXACT', 'テスト 停止中', 'PAUSED', 50),
    ('96205', '96002', '96102', 'sd', 'ad_group', 'product', false, NULL, 'B0DUMMY', 'ENABLED', 30),
    ('96206', '96003', '96103', 'sp', 'ad_group', 'keyword', false, 'EXACT', 'テスト 運用中', 'ENABLED', 30)`);
  // 自動運用のルールを始められるのは人だけ
  await db.query(`SELECT set_config('app.actor_kind', 'user', false), set_config('app.actor_user_id', $1, false)`, [String(owner)]);
  await db.query(`INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, max_bid, approved_by) VALUES ('active', 17, 23, 50, 150, 100, $1)`, [owner]);
  await db.query(`INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) SELECT id, '96003' FROM core.ad_pacing_rules WHERE status = 'active'`);
  await db.query(`INSERT INTO core.ad_pacing_bases (rule_id, target_id, campaign_id, base_bid, last_bid) SELECT id, '96206', '96003', 60, 30 FROM core.ad_pacing_rules WHERE status = 'active'`);
  await db.query(`INSERT INTO core.ad_auto_changes (rule_id, campaign_id, hour_jst, multiplier_pct, targets_changed, reason, ok) SELECT id, '96003', 3, 50, 1, 'テスト', true FROM core.ad_pacing_rules WHERE status = 'active'`);
});
beforeEach(() => {
  calls.length = 0;
  reject = [];
});
afterAll(async () => {
  await getPool().end();
});

it("一覧：除外・停止中は出さない。入札がなければ広告グループの入札", async () => {
  const all = await listCampaignBids();
  expect(all.get("96001")!.targets.map((t) => [t.targetId, t.bid, t.sent]).sort()).toEqual([["96201", 40, 40], ["96202", 50, 50]]);
  // 自動運用の対象は、基本の入札と、いま Amazon に入っている入札
  expect(all.get("96003")!.targets.map((t) => [t.bid, t.sent])).toEqual([[60, 30]]);
});

it("決まりに合わない変更は、1件でもあれば何も送らない", async () => {
  const go = (id: string, changes: { targetId: string; from: number; to: number }[]) => changeBids(owner, id, changes, config, fake);
  expect((await go("96001", [{ targetId: "96201", from: 40, to: 45 }, { targetId: "96202", from: 50, to: 501 }])).message).toContain("1日の予算");
  expect((await go("96001", [{ targetId: "96202", from: 49, to: 60 }])).message).toContain("読み直してください");
  expect((await go("96001", [{ targetId: "96205", from: 30, to: 40 }])).ok).toBe(false); // ほかのキャンペーンのターゲット
  expect((await go("96001", [{ targetId: "96204", from: 50, to: 40 }])).ok).toBe(false); // 停止中
  expect((await go("96001", [{ targetId: "96202", from: 50, to: 50 }])).message).toContain("今と同じ");
  expect((await go("96003", [{ targetId: "96206", from: 60, to: 101 }])).message).toContain("1クリックの上限");
  expect(calls).toEqual([]);
  expect(await records("96001")).toEqual([]);
});

it("まとめて変える：成功した分だけ手元も変え、失敗した分は失敗として残す", async () => {
  reject = ["96202"];
  const r = await changeBids(owner, "96001", [{ targetId: "96201", from: 40, to: 45 }, { targetId: "96202", from: 50, to: 55 }], config, fake);
  expect(r.ok).toBe(false);
  expect(r.message).toContain("1件は変えました。1件は変えられませんでした");
  expect(calls).toEqual([{ path: "/adsApi/v1/update/targets", body: { targets: [{ targetId: "96201", bid: { bid: 45 } }, { targetId: "96202", bid: { bid: 55 } }] } }]);
  expect([await bidOf("96201"), await bidOf("96202")]).toEqual([45, 50]);
  expect(await records("96001")).toEqual([
    { status: "applied", cur: 40, next: 45, target_id: "96201", ids: ["96201"], origin: "manual", decided_by: owner },
    { status: "failed", cur: 50, next: 55, target_id: "96202", ids: ["96202"], origin: "manual", decided_by: owner },
  ]);
});

it("SD は従来の形で送る", async () => {
  expect((await changeBids(owner, "96002", [{ targetId: "96205", from: 30, to: 35 }], config, fake)).ok).toBe(true);
  expect(calls).toEqual([{ path: "/sd/targets", body: [{ targetId: 96205, bid: 35 }] }]);
  expect(await bidOf("96205")).toBe(35);
});

it("自動運用の対象：基本の入札を変え、いまの割合を掛けて送る", async () => {
  const r = await changeBids(owner, "96003", [{ targetId: "96206", from: 60, to: 80 }], config, fake);
  expect(r).toEqual({ ok: true, message: "入札を1件変えました。いまの時間帯の割合を掛けて 40円 で送りました。" });
  expect(calls[0].body).toEqual({ targets: [{ targetId: "96206", bid: { bid: 40 } }] });
  expect(await query(`SELECT base_bid, last_bid FROM core.ad_pacing_bases WHERE target_id = '96206'`)).toEqual([{ base_bid: 80, last_bid: 40 }]);
  expect(await bidOf("96206")).toBe(40);
  expect((await records("96003")).map((x) => [x.cur, x.next])).toEqual([[60, 80]]);
});
