// 広告の判断に使う「売れる在庫」の数え方（テスト用 DB。機種・出品・広告はすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sellableBySeries } from "@/lib/amazon-ads/policy";
import { generateProposals, listOpenProposals } from "@/lib/amazon-ads/proposals";
import { getPool, query } from "@/lib/db";

const NOW = new Date("2026-06-15T03:00:00Z");
let sku = 0;
const sellable = async () => (await sellableBySeries()).get(`sku:${sku}`);
const report = (set: string) => getPool().query(`UPDATE core.amazon_report_listings SET ${set} WHERE seller_sku = 'ZB-SELL-FBM'`);
const kinds = async () => {
  await generateProposals({ kind: "system" }, NOW);
  return (await listOpenProposals()).filter((p) => p.campaignId === "86001").map((p) => p.kind);
};

beforeAll(async () => {
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  sku = (await query<{ id: number }>(`INSERT INTO core.skus (code, name, list_price, amazon_fulfillment) VALUES ('ZB-SELL', '受注して組む機種', 159800, 'fbm') RETURNING id::int AS id`))[0].id;
  await db.query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fbm', 'ZB-SELL-FBM', 'B0SELLTST1')`, [sku]);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('86001', 'sp', 'テスト 受注生産', 'ENABLED', 500, now())`);
  await db.query(`INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ('86101', '86201', '86001', 'sp', 'ENABLED', '{B0SELLTST1}')`);
});
afterAll(async () => {
  await getPool().end();
});

describe("売れる在庫", () => {
  it("レポートにまだない出品は、出荷待ちの個体で数える（なければ0台で、止める案）", async () => {
    expect(await sellable()).toBe(0);
    expect(await kinds()).toEqual(["pause"]);
  });
  it("完成品が0台でも、Amazon の出品の数があれば売れる。止める案は消える", async () => {
    await getPool().query(
      `INSERT INTO core.amazon_report_listings (seller_sku, asin, item_name, fulfillment, status, price, quantity) VALUES ('ZB-SELL-FBM', 'B0SELLTST1', 'ダミー', 'fbm', 'Active', 159800, 30)`,
    );
    expect(await sellable()).toBe(30);
    expect(await kinds()).toEqual([]);
  });
  it("数が0・販売中でない・なくなった出品は0台。数が読めなければ個体で数える", async () => {
    await report("quantity = 0");
    expect(await sellable()).toBe(0);
    expect(await kinds()).toEqual(["pause"]);
    await report("quantity = 30, status = 'Inactive'");
    expect(await sellable()).toBe(0);
    await report("status = '出品中'");
    expect(await sellable()).toBe(30);
    await report("gone_at = now()");
    expect(await sellable()).toBe(0);
    await report("gone_at = NULL, quantity = NULL");
    expect(await sellable()).toBe(0);
  });
  it("代表が画面で止めた広告は、在庫があっても再開の案を出さない。在庫切れの案で止めたものだけ再開の案を出す", async () => {
    await report("gone_at = NULL, quantity = 30");
    const db = getPool();
    await db.query(`UPDATE core.ad_campaigns SET state = 'PAUSED' WHERE campaign_id = '86001'`);
    const [{ id: owner }] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
    const paused = (origin: string, at: string) =>
      db.query(
        `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason, origin, status, decided_by, decided_at, applied_at) VALUES ('pause', 'sp', '86001', 'テスト', $1, 'applied', $2, $3, $3)`,
        [origin, owner, at],
      );
    await paused("rule", "2026-06-10T00:00:00Z");
    expect(await kinds()).toEqual(["resume"]);
    await paused("manual", "2026-06-11T00:00:00Z");
    expect(await kinds()).toEqual([]);
  });
  it("FBA の販売可能は足す。FBA だけの機種では、自社出荷の出品の数を数えない", async () => {
    await report("quantity = 30");
    await getPool().query(`INSERT INTO core.fba_inventory_snapshots (captured_at, sku_id, fulfillable) VALUES (clock_timestamp(), $1, 4)`, [sku]);
    await getPool().query(`UPDATE core.skus SET amazon_fulfillment = 'both' WHERE id = $1`, [sku]);
    expect(await sellable()).toBe(34);
    await getPool().query(`UPDATE core.skus SET amazon_fulfillment = 'fba' WHERE id = $1`, [sku]);
    expect(await sellable()).toBe(4);
  });
});
