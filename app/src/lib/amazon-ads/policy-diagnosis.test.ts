// 方針表・ビジネスレポートの取り込み・週1回の診断（テスト用 DB。SP-API はまねる。ASIN・数字は作ったダミー）
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stepTrafficImport } from "@/lib/amazon/traffic-report";
import type { ReportsApi } from "@/lib/amazon/sp-api";
import { runDiagnosisIfDue, latestDiagnosis } from "@/lib/amazon-ads/diagnosis";
import { getSeriesPolicies, setSeriesPolicy, setSkuRole } from "@/lib/amazon-ads/policy";
import { getPool, query } from "@/lib/db";

let owner = 0;
const created: { type: string; opts: unknown }[] = [];
let status = "IN_PROGRESS";
const api: ReportsApi = {
  async createReport(type, opts) {
    created.push({ type, opts });
    return `trafficrep${created.length}`;
  },
  async getReport() {
    return { status, documentId: status === "DONE" ? "doc-traffic-1" : null };
  },
  async downloadReport() {
    return new Uint8Array(gzipSync(Buffer.from("x")).length ? Buffer.from(JSON.stringify({ salesAndTrafficByAsin: [
      { parentAsin: "B0ZBDUMMY0", childAsin: "B0ZBDUMMY1", salesByAsin: { unitsOrdered: 1, orderedProductSales: { amount: 129800 } }, trafficByAsin: { sessions: 90, pageViews: 130 } },
    ] })) : []);
  },
};

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("方針表", () => {
  it("代表が保存できる。自動の処理は書けない（DB が止める）", async () => {
    expect((await setSeriesPolicy(owner, "sku:1", { tacosTargetPct: 5, ratioPct: 90, autoSharePct: 35 })).ok).toBe(true);
    expect((await getSeriesPolicies()).get("sku:1")).toMatchObject({ tacosTargetPct: 5, ratioPct: 90, autoSharePct: 35 });
    const sku = (await query<{ id: number }>("SELECT id::int AS id FROM core.skus ORDER BY id LIMIT 1"))[0].id;
    expect((await setSkuRole(owner, sku, "main", "入口の機種")).ok).toBe(true);
    expect((await setSkuRole(owner, sku, "boss", "")).ok).toBe(false);
    const db = getPool();
    await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
    await expect(db.query(`UPDATE core.ad_series_policies SET ratio_pct = 50 WHERE series_key = 'sku:1'`)).rejects.toThrow("人だけ");
  });
});

describe("ビジネスレポートの取り込み", () => {
  const NOW = new Date("2026-08-20T03:00:00Z");
  it("きのうの分を1日ぶん頼み、できたら子 ASIN ごとに残す。次はその前の日を頼む", async () => {
    expect((await stepTrafficImport(api, NOW)).status).toBe("requested");
    expect(created[0]).toMatchObject({ type: "GET_SALES_AND_TRAFFIC_REPORT", opts: { dataStartTime: "2026-08-19T00:00:00+09:00" } });
    expect((await stepTrafficImport(api, NOW)).status).toBe("waiting");
    status = "DONE";
    expect(await stepTrafficImport(api, NOW)).toMatchObject({ status: "imported", day: "2026-08-19", rows: 1 });
    expect(await query(`SELECT metric_date::text AS d, asin, sessions, units, sales::int FROM core.asin_traffic_daily WHERE asin = 'B0ZBDUMMY1'`)).toEqual([
      { d: "2026-08-19", asin: "B0ZBDUMMY1", sessions: 90, units: 1, sales: 129800 },
    ]);
    expect((await stepTrafficImport(api, NOW)).day).toBe("2026-08-18");
  });
});

describe("週1回の診断", () => {
  it("月曜以外は作らない。作るとシリーズごとに数字を残し、代表の ToDo を出す（Claude の鍵がない環境では数字だけ）", async () => {
    expect(await runDiagnosisIfDue(new Date("2026-08-20T03:00:00Z"), { env: {} })).toMatchObject({ ran: false });
    const db = getPool();
    await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
    await db.query(
      `INSERT INTO core.ad_product_daily (metric_date, campaign_id, asin, seller_sku, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders)
       VALUES ('2026-08-18', '89001', 'B0ZBDUMMY1', 'ZB-G5060-R5-FBA', 4000, 60, 4800, 129800, 1, 1, 129800, 1)`,
    );
    const r = await runDiagnosisIfDue(new Date("2026-08-24T03:00:00Z"), { env: {} }); // 月曜
    expect(r).toMatchObject({ ran: true, ai: "skipped" });
    const d = (await latestDiagnosis())!;
    expect(d.week).toBe("2026-08-24");
    const row = d.rows.find((x) => x.metrics.now.clicks === 60)!;
    expect(row.metrics.now).toMatchObject({ ctrPct: 1.5, sessions: 90, organicSessions: 30, pageCvrPct: 1.11 });
    expect(await query(`SELECT count(*)::int AS n FROM core.tasks WHERE source_ref = 'ads-diagnosis:2026-08-24'`)).toEqual([{ n: 1 }]);
    expect((await runDiagnosisIfDue(new Date("2026-08-24T05:00:00Z"), { env: {} })).ran).toBe(false); // 今週はもう作った
    await db.query(`DELETE FROM core.ad_product_daily WHERE campaign_id = '89001'`);
  });
});
