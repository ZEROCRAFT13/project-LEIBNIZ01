// シリーズごとの広告の集計（テスト用 DB。出品はダミーの種データ、金額は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seriesSummary } from "@/lib/amazon-ads/series";
import { getPool } from "@/lib/db";

const NOW = new Date("2026-08-20T03:00:00Z"); // きょう（日本時間）2026-08-20

beforeAll(async () => {
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(
    `INSERT INTO core.ad_product_daily (metric_date, campaign_id, ad_group_id, asin, seller_sku, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders) VALUES
       ('2026-08-10', '88001', '88101', 'B0ZBDUMMY1', 'ZB-G5060-R5-FBA', 1000, 20, 1600, 129800, 1, 1, 129800, 1),
       ('2026-08-11', '88001', '88101', 'B0ZBDUMMY1', 'ZB-G5060-R5-FBA', 800, 10, 900, 0, 0, 0, 0, 0),
       ('2026-06-01', '88001', '88101', 'B0ZBDUMMY1', 'ZB-G5060-R5-FBA', 800, 10, 999, 0, 0, 0, 0, 0)`,
  );
});
afterAll(async () => {
  await getPool().query(`DELETE FROM core.ad_product_daily WHERE campaign_id = '88001'`);
  await getPool().end();
});

describe("シリーズごとの集計（DB）", () => {
  it("期間の中の広告した商品の実績を、出品 → 機種（台帳にない機種は機種ごと）でまとめる", async () => {
    const v = await seriesSummary(30, NOW);
    expect([v.start, v.end, v.hasData]).toEqual(["2026-07-21", "2026-08-19", true]);
    const r5 = v.rows.find((r) => r.clicks === 30)!; // 種データでは台帳のシリーズか機種のまとまりのどちらか
    expect(r5).toMatchObject({ cost: 2500, clicks: 30, adSales: 129800, sameSkuSales: 129800, acosPct: 1.9 });
    const v90 = await seriesSummary(90, NOW);
    expect(v90.rows.find((r) => r.key === r5.key)!.cost).toBe(3499);
  });
});
