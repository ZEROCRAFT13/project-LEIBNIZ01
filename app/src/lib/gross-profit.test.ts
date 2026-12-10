// 月ごと・機種ごとの粗利（テスト用 DB。ダミーの機種・部品・仕入れ・Amazon の取引）。
// ほかのテストに左右されないよう、このテスト専用の機種 ZB-PROFIT-TEST と、2026年5月の取引を作る（ほかのテストが使わない月）。
// 機種の出荷方法は空にして、FBA・自社出荷の在庫のテストの数に入らないようにする（出品の記録だけで粗利は出る）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { getMonthProfit } from "@/lib/gross-profit";
import { getSalesSummary } from "@/lib/sales-summary";

let sku: number;
let gpu: number;
let mem: number;
let box: number;

const id = async (sql: string, params: unknown[] = []) => (await query<{ id: number }>(sql, params))[0].id;

/** 取引と内訳を1つのトランザクションで入れる（内訳の合計 = 取引の金額） */
async function addTx(
  settlement: number,
  key: string,
  t: { sellerSku?: string; orderNo?: string; qty?: number; posted: string; type?: string },
  lines: [string, string, number][],
) {
  const c = await getPool().connect();
  try {
    await c.query("BEGIN");
    const total = lines.reduce((a, l) => a + l[2], 0);
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, status, posted_at, order_no, seller_sku, quantity, total_amount)
       VALUES ($1, $2, $3, 'RELEASED', $4, $5, $6, $7, $8) RETURNING id`,
      [settlement, key, t.type ?? "Shipment", t.posted, t.orderNo ?? null, t.sellerSku ?? null, t.qty ?? null, total],
    );
    for (const [i, [label, category, amount]] of lines.entries()) {
      await c.query(
        `INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount) VALUES ($1, $2, $3, $4, $5)`,
        [r.rows[0].id, i + 1, label, category, amount],
      );
    }
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}

const sale = (price: number, commission: number, fba: number): [string, string, number][] => [
  ["Sales / Principal", "sales", price],
  ["Sales / Tax", "tax", Math.round(price / 10)],
  ["Expenses / Commission", "amazon_fees", commission],
  ["Expenses / FBA fees", "fba_fees", fba],
];

beforeAll(async () => {
  sku = await id(`INSERT INTO core.skus (code, name, list_price) VALUES ('ZB-PROFIT-TEST', '粗利のテスト機種', 330000) RETURNING id`);
  await query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', 'ZB-PROFIT-TEST-FBA', 'B0ZBPROF01')`, [sku]);
  gpu = await id(`INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('gpu', 'TEST', 'PROFIT-GPU', 'テストGPU', false) RETURNING id`);
  mem = await id(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required, provisional_cost) VALUES ('memory', 'TEST', 'PROFIT-MEM', 'テストメモリ', false, 6000) RETURNING id`,
  );
  box = await id(`INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('case', 'TEST', 'PROFIT-CASE', 'テストケース', false) RETURNING id`);
  const fan = await id(`INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('fan', 'TEST', 'PROFIT-FAN', 'テストファン', false) RETURNING id`);
  const slot = (name: string, category: string, qty: number, required = true) =>
    id(`INSERT INTO core.sku_slots (sku_id, slot, category, qty, required) VALUES ($1, $2, $3, $4, $5) RETURNING id`, [sku, name, category, qty, required]);
  const opts: [number, number][] = [
    [await slot("GPU", "gpu", 1), gpu],
    [await slot("MEMORY", "memory", 2), mem],
    [await slot("CASE", "case", 1), box],
    [await slot("FAN", "fan", 1, false), fan], // 付けなくてもよい枠は原価に入れない
  ];
  for (const [s, m] of opts) await query(`INSERT INTO core.sku_slot_options (slot_id, part_model_id) VALUES ($1, $2)`, [s, m]);

  // 仕入れ：GPU を 4月に2枚（税込 110,000・税 10,000 → 税抜 100,000）。取り消した仕入れと、90日より前の仕入れは使わない
  const supplier = await id(`INSERT INTO core.suppliers (name) VALUES ('粗利テストの店') RETURNING id`);
  const buy = async (on: string, status: string, unitPrice: number, unitTax: number) => {
    const p = await id(
      `INSERT INTO core.purchases (supplier_id, ordered_on, total_amount, tax_amount, payment_method, status) VALUES ($1, $2, $3, $4, 'card', $5) RETURNING id`,
      [supplier, on, unitPrice * 2, unitTax * 2, status],
    );
    await query(`INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax) VALUES ($1, $2, 'GPU', 2, $3, $4)`, [
      p,
      gpu,
      unitPrice,
      unitTax,
    ]);
  };
  await buy("2026-04-15", "received", 110_000, 10_000);
  await buy("2026-04-20", "cancelled", 1_100, 100);
  await buy("2026-02-01", "received", 11_000, 1_000);

  // 実際の原価が分かる個体（注文 503-0000000-0005001 にひもづく。GPU 95,000・メモリ 5,000×2・ケース 8,000）
  const unit = await id(`INSERT INTO core.units (sku_id, status) VALUES ($1, 'assembling') RETURNING id`, [sku]);
  const item = (model: number, cost: number) => id(`INSERT INTO core.part_items (part_model_id, cost_excl_tax) VALUES ($1, $2) RETURNING id`, [model, cost]);
  for (const [s, m, cost] of [
    ["GPU", gpu, 95_000],
    ["MEMORY", mem, 5_000],
    ["MEMORY", mem, 5_000],
    ["CASE", box, 8_000],
  ] as const) {
    await query(`INSERT INTO core.unit_parts (unit_id, part_item_id, slot) VALUES ($1, $2, $3)`, [unit, await item(m, cost), s]);
  }
  await query(`UPDATE core.units SET status = 'at_fba' WHERE id = $1`, [unit]);
  const order = await id(
    `INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount, status) VALUES ('amazon', '503-0000000-0005001', true, '2026-05-09T00:00:00Z', 330000, 'shipped') RETURNING id`,
  );
  await query(`INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) VALUES ($1, $2, '粗利のテスト機種', 1, 330000)`, [order, sku]);
  await query(`INSERT INTO core.order_units (order_id, unit_id, link_method) VALUES ($1, $2, 'manual')`, [order, unit]);

  // 2026年5月の取引：この機種が2台（1台は実際の原価が分かる）、広告費、機種に登録していない出品。4月の取引は入らない
  const settlement = await id(
    `INSERT INTO core.amazon_settlements (settlement_id, period_start, total_amount) VALUES ('PROFIT-TEST-GROUP', '2026-04-25T00:00:00Z', 0) RETURNING id`,
  );
  await addTx(settlement, "PF-1", { sellerSku: "ZB-PROFIT-TEST-FBA", orderNo: "503-0000000-0005001", qty: 1, posted: "2026-05-10T00:00:00Z" }, sale(300_000, -30_000, -5_000));
  await addTx(settlement, "PF-2", { sellerSku: "ZB-PROFIT-TEST-FBA", orderNo: "503-0000000-0005002", qty: 1, posted: "2026-05-31T14:59:00Z" }, [
    ...sale(300_000, -30_000, -5_000),
    ["Sales / Promotion", "promotion", -3_000],
  ]);
  await addTx(settlement, "PF-APR", { sellerSku: "ZB-PROFIT-TEST-FBA", orderNo: "503-0000000-0005003", qty: 1, posted: "2026-04-30T14:59:00Z" }, sale(1, 0, 0));
  await addTx(settlement, "PF-ADS", { posted: "2026-05-12T00:00:00Z", type: "ProductAdsPayment" }, [["（内訳なし）ProductAdsPayment", "ads", -40_000]]);
  await addTx(settlement, "PF-UNKNOWN", { sellerSku: "NOT-REGISTERED-1", orderNo: "503-0000000-0005004", qty: 1, posted: "2026-05-15T00:00:00Z" }, sale(50_000, -5_000, -1_000));
});

afterAll(async () => {
  await getPool().end();
});

describe("月ごと・機種ごとの粗利（テスト用 DB）", () => {
  it("ケースの単価がないうちは、見積もりの台の原価と粗利を出さず、単価を入れる型番を返す", async () => {
    const p = (await getMonthProfit("2026-05"))!;
    const r = p.rows.find((x) => x.skuId === sku)!;
    expect(r.row).toMatchObject({ units: 2, actualUnits: 1, cost: null, gross: null, costSource: "missing" });
    expect(r.standard.missing).toEqual(["CASE"]);
    expect(r.missingParts).toEqual([{ slot: "CASE", partModelId: box, modelNo: "PROFIT-CASE", name: "テストケース" }]);
    expect(p.totals.grossComplete).toBe(false);
  });

  it("仮の単価を入れると、実際の原価1台＋見積もり1台（GPU は仕入れの平均、メモリ・ケースは仮の単価）で粗利が出る", async () => {
    await query(`UPDATE core.part_models SET provisional_cost = 9000 WHERE id = $1`, [box]);
    const p = (await getMonthProfit("2026-05"))!;
    const r = p.rows.find((x) => x.skuId === sku)!;
    // 見積もり：GPU 100,000（4月の仕入れだけ）＋ メモリ 6,000×2 ＋ ケース 9,000 = 121,000。実際：95,000＋5,000×2＋8,000 = 113,000
    expect(r.standard).toMatchObject({ cost: 121_000, source: "provisional", missing: [] });
    expect(r.sums).toMatchObject({ sales: 600_000, promotion: -3_000, amazonFees: -60_000, fbaFees: -10_000, ads: 0 });
    expect(r.row).toEqual({
      units: 2,
      revenue: 597_000,
      fees: -70_000,
      cost: 234_000,
      costSource: "provisional",
      actualUnits: 1,
      gross: 293_000,
      perUnit: 146_500,
      marginPct: 48.8,
    });
    expect(r.sellerSkus).toEqual(["ZB-PROFIT-TEST-FBA"]);
    expect(r.kind).toBe("pc");
  });

  it("機種に登録していない出品は別の行（原価なし）。セラー SKU のない広告費は機種に割り振らず、合計から引く", async () => {
    const p = (await getMonthProfit("2026-05"))!;
    const u = p.rows.find((x) => x.code === "NOT-REGISTERED-1")!;
    expect(u).toMatchObject({ skuId: null, kind: null, name: "（機種に登録されていない出品）" });
    expect(u.row).toMatchObject({ units: 1, cost: null, gross: null });
    expect(p.unallocated).toMatchObject({ ads: -40_000, total: -40_000 });
    expect(p.totals.afterUnallocated).toBe(p.totals.gross - 40_000);
  });

  it("売上サマリー：粗利（広告費の前）− 広告費 = 貢献利益。原価のない出品の売上は別に出す", async () => {
    const [may] = await getSalesSummary(["2026-05"]);
    // PC と機種に登録していない出品に分かれる（PC の平均単価は PC だけ）
    expect(may.byKind.pc.units + may.byKind.unregistered.units).toBe(may.units);
    expect(may.byKind.unregistered).toMatchObject({ units: 1, missingUnits: 1 });
    expect(may.byKind.pc.avgPrice).toBe(Math.round(may.byKind.pc.revenue / may.byKind.pc.units));
    expect(may).toMatchObject({
      month: "2026-05",
      units: 3,
      revenue: 647_000,
      missingRevenue: 50_000,
      missingUnits: 1,
      fees: 70_000,
      cost: 234_000,
      gross: 293_000,
      ads: 40_000,
      otherCosts: 0,
      contribution: 253_000,
      hasData: true,
    });
  });

  it("4月の取引は5月に入らない。形のちがう月は null", async () => {
    const apr = (await getMonthProfit("2026-04"))!;
    expect(apr.rows.find((x) => x.skuId === sku)?.row.units).toBe(1);
    expect(await getMonthProfit("2026-1")).toBeNull();
  });
});
