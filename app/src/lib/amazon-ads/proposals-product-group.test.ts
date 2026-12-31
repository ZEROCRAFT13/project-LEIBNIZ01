// オートで売れた語句を足す先（テスト用 DB。キーワード・数字は作ったダミー）：商品ターゲティングの広告グループには足さない
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { generateProposals, listOpenProposals } from "@/lib/amazon-ads/proposals";
import { getPool } from "@/lib/db";

const profit = { id: 0 };
vi.mock("@/lib/gross-profit", () => ({ getMonthProfit: async () => ({ rows: [{ skuId: profit.id, row: { gross: 30000, revenue: 100000 } }] }) }));

const NOW = new Date("2026-05-20T03:00:00Z");
const TERM = "てすと ゲーミングpc";
const adds = async () => (await listOpenProposals()).filter((p) => p.kind === "keyword_add" && p.keyword === TERM).map((p) => p.campaignId);

beforeAll(async () => {
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  profit.id = (await db.query<{ id: number }>(`INSERT INTO core.skus (code, name, list_price) VALUES ('ZB-T-PG', 'テスト', 200000) RETURNING id::int AS id`)).rows[0].id;
  await db.query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', 'ZB-T-PG', 'B0TESTPG01')`, [profit.id]);
  await db.query(`INSERT INTO core.fba_inventory_snapshots (captured_at, sku_id, fulfillable) VALUES ('2026-05-19T00:00:00Z', $1, 5)`, [profit.id]);
  // 96601 オート、96602 商品ターゲティング（写しでは manual になる）
  for (const [c, t] of [["96601", "auto"], ["96602", "manual"]]) {
    await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, targeting, synced_at) VALUES ($1, 'sp', $1, 'ENABLED', $2, now())`, [c, t]);
    await db.query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ($1 || '1', $1, 'sp', 'g', 'ENABLED', 40)`, [c]);
    await db.query(`INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ($1 || '2', $1 || '1', $1, 'sp', 'ENABLED', '{B0TESTPG01}')`, [c]);
    await db.query(`INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-05-01', $1, 5000, 100, 8000, 500000, 5, 5)`, [c]);
    await db.query(
      `INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
       VALUES ('2026-05-18', 'sp', $1, $1 || '1', 'x', $2, 500, 20, 2000, 300000, 3, 3)`,
      [c, TERM],
    );
  }
  await db.query(`INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, match_type, expression, state, bid) VALUES ('966023', '96602', '966021', 'sp', 'ad_group', 'product', 'PRODUCT_EXACT', 'B0ZZRIVAL1', 'ENABLED', 40)`);
});
afterAll(async () => {
  await getPool().end();
});

it("同じシリーズに商品ターゲティングしかなければ、キーワードを足す案は出さない", async () => {
  await generateProposals({ kind: "system" }, NOW);
  expect(await adds()).toEqual([]);
});

it("キーワードのマニュアルがあれば、そちらに足す", async () => {
  const db = getPool();
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, targeting, synced_at) VALUES ('96603', 'sp', 'kw', 'ENABLED', 'manual', now())`);
  await db.query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ('966031', '96603', 'sp', 'g', 'ENABLED', 40)`);
  await db.query(`INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ('966032', '966031', '96603', 'sp', 'ENABLED', '{B0TESTPG01}')`);
  await generateProposals({ kind: "system" }, NOW);
  expect(await adds()).toEqual(["96603"]);
});
