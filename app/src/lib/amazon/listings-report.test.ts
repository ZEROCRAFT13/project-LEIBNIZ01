// 出品詳細レポートの取り込みと、機種へのひもづけ（テスト用 DB。SP-API はまねる。出品はすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSkusFromProposals, listSkuProposals } from "@/lib/amazon/listing-skus";
import { importListingsNow, listImportedListings, registerReportListing, registerSuggested, stepListingsImport } from "@/lib/amazon/listings-report";
import type { ReportsApi } from "@/lib/amazon/sp-api";
import { getPool, query } from "@/lib/db";

let owner = 0;
let skuA = 0;
let skuB = 0;
let status = "IN_PROGRESS";
let created = 0;
let report = "";
const api: ReportsApi = {
  async createReport() {
    created += 1;
    return `R${created}`;
  },
  async getReport() {
    return { status, documentId: status === "DONE" ? "DOC1" : null };
  },
  async downloadReport() {
    return new TextEncoder().encode(report);
  },
};
const header = "item-name\tseller-sku\tprice\tquantity\tasin1\tfulfillment-channel\tstatus";

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  [{ id: skuA }] = await query<{ id: number }>(`INSERT INTO core.skus (code, name, list_price) VALUES ('ZB-RPT-A', 'テスト機種A', 159800) RETURNING id`);
  [{ id: skuB }] = await query<{ id: number }>(`INSERT INTO core.skus (code, name, list_price) VALUES ('ZB-RPT-B', 'テスト機種B', 154800) RETURNING id`);
  await query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fbm', 'ZB-RPT-B-OLD', 'B0RPTOLD01')`, [skuB]);
  // ほかのテストの頼みかけは片付ける
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`UPDATE core.amazon_report_requests SET status = 'failed', finished_at = now(), error = 'テストの前に片付け' WHERE status = 'pending'`);
});
afterAll(async () => {
  await getPool().end();
});

describe("出品詳細レポートの取り込み", () => {
  it("頼む → 作っているあいだは待つ → できたら取り込む → 20時間は頼み直さない", async () => {
    const now = new Date("2026-12-16T09:00:00Z");
    expect(await stepListingsImport(api, { force: true, now })).toMatchObject({ status: "requested" });
    expect(await stepListingsImport(api, { now })).toMatchObject({ status: "waiting" });
    status = "DONE";
    report = [
      header,
      "テスト機種A 白\tZB-RPT-A-FBA\t159800\t\tB0RPTTEST1\tAMAZON_JP\tActive",
      "テスト機種B 新\tZB-RPT-B-NEW\t154800\t2\tB0RPTTEST2\tDEFAULT\tActive",
      "親\tZB-RPT-PARENT\t\t\tB0RPTPARNT\tDEFAULT\t",
      "どの機種でもない\tOTHER-RPT-1\t1000\t1\tB0RPTTEST3\tDEFAULT\tActive",
    ].join("\n");
    expect(await stepListingsImport(api, { now })).toEqual({ status: "imported", rows: 4, message: "出品を 4 件読み込みました。" });
    expect(await stepListingsImport(api, { now: new Date("2026-12-16T20:00:00Z") })).toMatchObject({ status: "fresh" });

    const { rows } = await listImportedListings();
    const by = (s: string) => rows.find((r) => r.sellerSku === s)!;
    expect(by("ZB-RPT-A-FBA")).toMatchObject({ fulfillment: "fba", registered: null, suggestion: { skuId: skuA, code: "ZB-RPT-A", conflict: null } });
    expect(by("ZB-RPT-B-NEW").suggestion).toMatchObject({ skuId: skuB, conflict: expect.stringContaining("ZB-RPT-B-OLD") }); // 同じ出荷方法の別の出品がある
    expect(by("ZB-RPT-PARENT")).toMatchObject({ parent: true, suggestion: null });
    expect(by("OTHER-RPT-1").suggestion).toBeNull();
  });

  it("提案どおりにまとめてひもづける（ぶつかるもの・親・提案なしはしない）。手でも選べる", async () => {
    const r = await registerSuggested(owner);
    expect(r.message).toMatch(/^\d+件ひもづけました/);
    const [a] = await query<{ seller_sku: string; asin: string; fulfillment: string }>(`SELECT seller_sku, asin, fulfillment FROM core.amazon_listings WHERE sku_id = $1 AND active`, [skuA]);
    expect(a).toEqual({ seller_sku: "ZB-RPT-A-FBA", asin: "B0RPTTEST1", fulfillment: "fba" });
    const [k] = await query<{ amazon_fulfillment: string }>(`SELECT amazon_fulfillment FROM core.skus WHERE id = $1`, [skuA]);
    expect(k.amazon_fulfillment).toBe("fba");
    // ぶつかるもの（機種B の FBM には別の出品がある）は入れ替えない
    expect(await registerReportListing(owner, "ZB-RPT-B-NEW", skuB)).toMatchObject({ ok: false, message: expect.stringContaining("ZB-RPT-B-OLD") });
    // 手で別の機種に：機種A に FBM として足すと「両方」になり、FBA の出品は残る
    expect(await registerReportListing(owner, "OTHER-RPT-1", skuA)).toMatchObject({ ok: true });
    const both = await query<{ fulfillment: string }>(`SELECT fulfillment FROM core.amazon_listings WHERE sku_id = $1 AND active ORDER BY fulfillment`, [skuA]);
    expect(both.map((x) => x.fulfillment)).toEqual(["fba", "fbm"]);
    expect((await query<{ amazon_fulfillment: string }>(`SELECT amazon_fulfillment FROM core.skus WHERE id = $1`, [skuA]))[0].amazon_fulfillment).toBe("both");
    expect(await registerReportListing(owner, "NOT-IMPORTED", skuA)).toMatchObject({ ok: false });
  });

  it("次のレポートになかった出品は「消えた」にする。今すぐ読み込むは、できるまで少し待つ", async () => {
    status = "DONE";
    report = [header, "テスト機種A 白\tZB-RPT-A-FBA\t149800\t\tB0RPTTEST1\tAMAZON_JP\tActive"].join("\n");
    const r = await importListingsNow(api, async () => {});
    expect(r).toMatchObject({ status: "imported", rows: 1 });
    const { rows } = await listImportedListings();
    expect(rows.find((x) => x.sellerSku === "ZB-RPT-B-NEW")?.gone).toBe(true);
    expect(rows.find((x) => x.sellerSku === "ZB-RPT-A-FBA")).toMatchObject({ gone: false, price: 149800 });
    expect(await registerReportListing(owner, "ZB-RPT-B-NEW", skuB)).toMatchObject({ ok: false, message: expect.stringContaining("もうありません") });
    status = "IN_PROGRESS";
    expect(await importListingsNow(api, async () => {})).toMatchObject({ status: "waiting" });
  });

  it("空白・日本語のセラー SKU も読み込み、機種の案から作れる。読めなかった行は件数と ASIN を知らせる", async () => {
    status = "DONE";
    report = [header, "テスト小物 デスク用\t小物 A 1\t1980\t\tB0RPTTEST5\tAMAZON_JP\tActive", `長すぎ\t${"X".repeat(41)}\t1980\t\tB0RPTTEST6\tAMAZON_JP\tActive`].join("\n");
    const r = await importListingsNow(api, async () => {});
    expect(r).toMatchObject({ status: "imported", rows: 1, message: "出品を 1 件読み込みました。セラー SKU の形が合わず読めなかった出品が 1 件あります（B0RPTTEST6）。" });
    const p = (await listSkuProposals()).find((x) => x.key === "小物 A 1")!;
    expect(p).toMatchObject({ kind: "parts", fulfillment: "fba" });
    expect(await createSkusFromProposals(owner, [p.key])).toMatchObject({ ok: true });
    expect(await query(`SELECT asin FROM core.amazon_listings WHERE seller_sku = '小物 A 1' AND active`)).toEqual([{ asin: "B0RPTTEST5" }]);
  });
});
