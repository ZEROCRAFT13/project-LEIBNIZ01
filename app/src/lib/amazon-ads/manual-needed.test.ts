// 「マニュアルを作る」案（テスト用 DB。キーワード・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { generateProposals, listManualNeeded } from "@/lib/amazon-ads/proposals";
import { getPool } from "@/lib/db";

const profit = { id: 0 };
vi.mock("@/lib/gross-profit", () => ({ getMonthProfit: async () => ({ rows: [{ skuId: profit.id, row: { gross: 30000, revenue: 100000 } }] }) }));

const NOW = new Date("2026-05-20T03:00:00Z");
let asin = "";
let listingId = 0;
const stamp = String(Date.now()).slice(-6);

beforeAll(async () => {
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  // この確かめ専用の機種と出品（ほかのテストの在庫に効かないように）
  const sku = (await db.query<{ id: number }>(`INSERT INTO core.skus (code, name, list_price) VALUES ($1, 'テスト マニュアルなし', 200000) RETURNING id::int AS id`, [`ZB-T-MN-${stamp}`])).rows[0];
  asin = `B0MN${stamp}`;
  listingId = (await db.query<{ id: number }>(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', $2, $3) RETURNING id::int AS id`, [sku.id, `ZB-MN-${stamp}`, asin])).rows[0].id;
  profit.id = sku.id;
  const l = { sku_id: sku.id };
  // 在庫がある（在庫切れで止める案にならない）
  await db.query(`INSERT INTO core.fba_inventory_snapshots (captured_at, sku_id, fulfillable) VALUES ('2026-05-19T00:00:00Z', $1, 5) ON CONFLICT DO NOTHING`, [l.sku_id]);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, targeting, synced_at) VALUES ('95501', 'sp', 'テスト オートだけ', 'ENABLED', 'auto', now()) ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ('95511', '95501', 'sp', 'オート', 'ENABLED', 40) ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ('95521', '95511', '95501', 'sp', 'ENABLED', $1) ON CONFLICT (ad_id) DO UPDATE SET asins = EXCLUDED.asins`, [[asin]]);
  await db.query(`INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-05-01', '95501', 5000, 100, 8000, 500000, 5, 5) ON CONFLICT DO NOTHING`);
  await db.query(
    `INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, match_type, search_term, impressions, clicks, cost, sales, orders, units)
     VALUES ('2026-05-18', 'sp', '95501', '95511', NULL, 'close-match', NULL, 'てすと 昇格 ゲーミングpc', 500, 20, 2000, 300000, 3, 3)`,
  );
});
afterAll(async () => {
  await getPool().end();
});

describe("「マニュアルを作る」案（追加設計書 8章）", () => {
  it("オートで昇格させたい語句があるのに同じシリーズのマニュアルがなければ、案として残し、出品をつけて返す", async () => {
    await generateProposals({ kind: "system" }, NOW);
    const list = await listManualNeeded();
    const m = list.find((x) => x.terms.some((t) => t.term === "てすと 昇格 ゲーミングpc"));
    expect(m).toBeDefined();
    expect(m!.listingIds).toContain(listingId);
    expect(m!.terms.find((t) => t.term === "てすと 昇格 ゲーミングpc")!.bid).toBeGreaterThan(0);
  });
});
