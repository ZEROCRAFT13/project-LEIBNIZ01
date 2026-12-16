// 出品台帳の子の構成から機種と構成表を作る（テスト用 DB。データはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";
import { applyLedgerSkus, planLedgerSkus } from "@/lib/listing/ledger-skus";
import { getListingPartForEdit, setListingPartModels } from "@/lib/listing/part-models";

let owner = 0;
let gpu60 = 0;
let gpu60b = 0;
let mb = 0;
let existingSku = 0;
const parse = (b: unknown) => {
  const r = parseLedgerBackup(JSON.stringify(b));
  if (!r.ok) throw new Error(r.message);
  return r.data;
};
const partId = async (key: string) => (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE key = $1`, [key]))[0].id;
const childId = async (key: string) => (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_children WHERE key = $1`, [key]))[0].id;
const slotsOf = async (skuId: number) =>
  (
    await query<{ slot: string; qty: number; models: string }>(
      `SELECT s.slot, s.qty, coalesce((SELECT string_agg(m.model_no, ',' ORDER BY m.model_no) FROM core.sku_slot_options o JOIN core.part_models m ON m.id = o.part_model_id WHERE o.slot_id = s.id), '') AS models
         FROM core.sku_slots s WHERE s.sku_id = $1 ORDER BY s.sort_order`,
      [skuId],
    )
  ).map((r) => `${r.slot}:${r.qty}${r.models ? `:${r.models}` : ""}`);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await withActor({ kind: "system" }, async (c) => {
    const pm = async (category: string, model: string, name: string) =>
      (await c.query<{ id: number }>(`INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ($1, 'TESTW', $2, $3, true) RETURNING id::int AS id`, [category, model, name])).rows[0].id;
    gpu60 = await pm("gpu", "W-5060-A", "GeForce RTX 5060 テストA");
    gpu60b = await pm("gpu", "W-5060-B", "GeForce RTX 5060 テストB");
    mb = await pm("motherboard", "W-B550", "B550 テスト");
    // 出品レポートから作ったような、今ある機種（DMW-K1 の出品がある。構成表は一部だけ）
    existingSku = (await c.query<{ id: number }>(`INSERT INTO core.skus (code, name, list_price, amazon_fulfillment) VALUES ('DMW-K1', 'レポートから作った機種', 100000, 'fba') RETURNING id::int AS id`)).rows[0].id;
    await c.query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', 'DMW-K1', 'B0DMWTEST1')`, [existingSku]);
    const cpu = (await c.query<{ id: number }>(`INSERT INTO core.sku_slots (sku_id, slot, category, qty, sort_order) VALUES ($1, 'CPU', 'cpu', 1, 1) RETURNING id::int AS id`, [existingSku])).rows[0].id;
    await c.query(`INSERT INTO core.sku_slots (sku_id, slot, category, qty, sort_order) VALUES ($1, 'SSD', 'ssd', 1, 2)`, [existingSku]);
    const cpuModel = await pm("cpu", "W-5700X", "Ryzen 7 5700X テスト");
    await c.query(`INSERT INTO core.sku_slot_options (slot_id, part_model_id) VALUES ($1, $2)`, [cpu, cpuModel]);
    // DMW-K2 は出品詳細レポートにある（ASIN と出荷方法）
    await c.query(
      `INSERT INTO core.amazon_report_listings (seller_sku, asin, item_name, fulfillment, status, price) VALUES ('DMW-K2', 'B0DMWTEST2', 'ダミー', 'fbm', 'Active', 249800)
       ON CONFLICT (seller_sku) DO UPDATE SET gone_at = NULL`,
    );
  });
  await importLedger(owner, "w.json", parse(ledgerBackup({ prefix: "w", extraChild: true, seriesName: "ダミーW" })));
});
afterAll(async () => {
  // ほかのテスト（FBA・自社出荷の機種を数えるもの）に入らないよう、作った機種と出品を使わないにする
  await withActor({ kind: "system" }, async (c) => {
    await c.query(`UPDATE core.amazon_listings SET active = false WHERE seller_sku LIKE 'DMW-%'`);
    await c.query(`UPDATE core.skus SET active = false, amazon_fulfillment = NULL WHERE code LIKE 'DMW-%'`);
  });
  await getPool().end();
});

describe("型番のひもづけ", () => {
  it("候補を出し、選んだ型番を保存する。種類のちがう型番は入れない", async () => {
    const p = (await getListingPartForEdit(await partId("wg60")))!;
    expect(p.candidates.filter((c) => c.suggested).map((c) => c.id).sort()).toEqual([gpu60, gpu60b].sort());
    expect(await setListingPartModels(owner, p.id, [gpu60, gpu60b])).toMatchObject({ ok: true });
    expect(await setListingPartModels(owner, p.id, [mb])).toMatchObject({ ok: false });
    expect(await setListingPartModels(owner, await partId("wmb"), [mb])).toMatchObject({ ok: true });
  });
});

describe("機種と構成表をそろえる", () => {
  it("案：作る・つなぐ・できない", async () => {
    const plan = await planLedgerSkus();
    const ids = new Map([["k1", await childId("wk1")], ["k2", await childId("wk2")], ["k4", await childId("wk4")]]);
    const row = (k: string) => plan.rows.find((r) => r.childId === ids.get(k))!;
    expect(row("k1")).toMatchObject({ action: "link", skuId: existingSku, code: "DMW-K1" });
    expect(row("k2")).toMatchObject({ action: "create", code: "DMW-K2", listing: { fulfillment: "fbm", asin: "B0DMWTEST2" }, listPrice: 249801 });
    expect(row("k2").emptySlots).toContain("CPU");
    expect(row("k4")).toMatchObject({ action: "create", code: "DMW-K4" });
    // 出品しない子（k3）は、機種がないので出さない
    expect(plan.rows.some((r) => r.childId === undefined)).toBe(false);
  });

  it("そろえる：構成表の全部の枠と型番、出品、子と機種のつながり", async () => {
    const r = await applyLedgerSkus(owner);
    expect(r.failed).toEqual([]);
    const [k2] = await query<{ id: number; name: string; list_price: number; amazon_fulfillment: string; fbm_stock_target: number }>(
      `SELECT id::int AS id, name, list_price::int AS list_price, amazon_fulfillment, fbm_stock_target FROM core.skus WHERE code = 'DMW-K2'`,
    );
    expect(k2).toMatchObject({ name: "ダミーW ブラック / RTX 5070 / Ryzen 7 5700X / DDR4 16GB×2 / 1TB NVMe", list_price: 249801, amazon_fulfillment: "fbm", fbm_stock_target: 0 });
    expect(await slotsOf(k2.id)).toEqual(["CPU:1", "GPU:1", "MB:1:W-B550", "MEMORY:2", "SSD:1", "CASE:1", "FAN:3", "FAN_2:1", "OS:1", "EXTRA:5"]);
    const [l] = await query<{ seller_sku: string; asin: string }>(`SELECT seller_sku, asin FROM core.amazon_listings WHERE sku_id = $1`, [k2.id]);
    expect(l).toEqual({ seller_sku: "DMW-K2", asin: "B0DMWTEST2" });
    const [k4] = await query<{ id: number }>(`SELECT id::int AS id FROM core.skus WHERE code = 'DMW-K4'`);
    expect((await slotsOf(k4.id)).slice(0, 2)).toEqual(["CPU:1", `GPU:1:W-5060-A,W-5060-B`]);
    // 今ある機種：CPU の型番（ひもづけなし）は残し、足りない枠を足す。定価は売価に
    expect(await slotsOf(existingSku)).toEqual(["CPU:1:W-5700X", "GPU:1:W-5060-A,W-5060-B", "MB:1:W-B550", "MEMORY:2", "SSD:1", "CASE:1", "FAN:3", "FAN_2:1", "OS:1", "EXTRA:5"]);
    const [ex] = await query<{ list_price: number }>(`SELECT list_price::int AS list_price FROM core.skus WHERE id = $1`, [existingSku]);
    expect(ex.list_price).toBe(199800);
    const links = await query<{ key: string; sku_id: number | null }>(`SELECT key, sku_id::int AS sku_id FROM core.listing_children WHERE key IN ('wk1', 'wk2', 'wk3', 'wk4') ORDER BY key`);
    expect(links.map((x) => [x.key, x.sku_id !== null])).toEqual([["wk1", true], ["wk2", true], ["wk3", false], ["wk4", true]]);
  });

  it("もう一度：そのまま。型番を変えると、その枠だけ直す", async () => {
    let plan = await planLedgerSkus();
    const k4 = await childId("wk4");
    expect(plan.rows.find((r) => r.childId === k4)?.action).toBe("same");
    await setListingPartModels(owner, await partId("wg60"), [gpu60]);
    plan = await planLedgerSkus();
    const row = plan.rows.find((r) => r.childId === k4)!;
    expect(row.action).toBe("update");
    expect(row.changes?.options).toEqual([{ id: expect.any(Number), slot: "GPU", add: [], remove: [gpu60b] }]);
    await applyLedgerSkus(owner);
    const [sku] = await query<{ id: number }>(`SELECT id::int AS id FROM core.skus WHERE code = 'DMW-K4'`);
    expect((await slotsOf(sku.id))[1]).toBe("GPU:1:W-5060-A");
  });
});
