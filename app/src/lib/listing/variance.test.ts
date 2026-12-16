// 見込み原価を固め、月ごとに実績と比べる（テスト用 DB。データはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";
import { applyLedgerSkus } from "@/lib/listing/ledger-skus";
import { setListingPartModels } from "@/lib/listing/part-models";
import { setPartEstCost } from "@/lib/listing/pricing";
import { ensureVarianceTask, estimateForSku, freezeEstCost, getVariance, getVarianceTrend } from "@/lib/listing/variance";

let owner = 0;
let skuId = 0;
let gpuModel = 0;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const r = parseLedgerBackup(JSON.stringify(ledgerBackup({ prefix: "v", seriesName: "ダミーV" })));
  if (!r.ok) throw new Error(r.message);
  await importLedger(owner, "v.json", r.data);
  const os = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE key = 'vos'`))[0].id;
  await setPartEstCost(owner, os, 14500);
  await applyLedgerSkus(owner);
  skuId = (await query<{ sku_id: number }>(`SELECT sku_id::int AS sku_id FROM core.listing_children WHERE key = 'vk2'`))[0].sku_id;
  gpuModel = (await query<{ id: number }>(`INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('gpu', 'TESTV', 'V-5070', 'RTX 5070 テストV', false) RETURNING id::int AS id`))[0].id;
});
afterAll(async () => {
  await withActor({ kind: "system" }, async (c) => {
    await c.query(`UPDATE core.amazon_listings SET active = false WHERE seller_sku LIKE 'DMV-%'`);
    await c.query(`UPDATE core.skus SET active = false, amazon_fulfillment = NULL WHERE id = $1`, [skuId]);
  });
  await getPool().end();
});

describe("見込みと実績の差", () => {
  it("機種の見込み原価（税抜）と内訳", async () => {
    const e = (await estimateForSku(skuId))!;
    // ケース 6,800 + RTX 5070 88,000 + CPU 21,000 + メモリ 6,500×2 + SSD 9,800 + B550 11,000 + OS 14,500 + ファン 900×3 + 900 + ルール 2,500
    expect(e.estEx).toBe(170200);
    expect(e.lines.find((l) => l.label === "グラボ")).toEqual({ label: "グラボ", name: "RTX 5070", qty: 1, unit_ex: 88000 });
  });

  it("固めて、出荷した月で実績と比べる。部品ごとの平均単価も出す", async () => {
    await withActor({ kind: "system" }, async (c) => {
      const unit = (await c.query<{ id: number }>(`INSERT INTO core.units (sku_id, status, shipped_at) VALUES ($1, 'shipped', '2026-11-10T03:00:00Z') RETURNING id::int AS id`, [skuId])).rows[0].id;
      await freezeEstCost(c, unit, skuId);
      await freezeEstCost(c, unit, skuId); // 2回目は何もしない
      for (const [model, cost, alloc] of [[gpuModel, 80000, 2000], [gpuModel, 83000, 1000]] as const) {
        const item = (await c.query<{ id: number }>(`INSERT INTO core.part_items (part_model_id, cost_excl_tax, alloc_cost, received_at) VALUES ($1, $2, $3, '2026-11-05T01:00:00Z') RETURNING id::int AS id`, [model, cost, alloc])).rows[0].id;
        if (cost === 80000) await c.query(`INSERT INTO core.unit_parts (unit_id, part_item_id, slot, override_reason) VALUES ($1, $2, 'GPU', 'テスト')`, [unit, item]);
      }
      const other = (await c.query<{ id: number }>(`INSERT INTO core.part_items (part_model_id, cost_excl_tax) VALUES ($1, 70000) RETURNING id::int AS id`, [gpuModel])).rows[0].id;
      await c.query(`INSERT INTO core.unit_parts (unit_id, part_item_id, slot, override_reason) VALUES ($1, $2, 'CPU', 'テスト')`, [unit, other]);
    });
    await setListingPartModels(owner, (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE key = 'vg70'`))[0].id, [gpuModel]);
    const v = (await getVariance("2026-11"))!;
    const row = v.rows.find((r) => r.skuId === skuId)!;
    // 実績 ＝ 80,000 + 70,000（組み込んだ部品の原価。振り分けた諸費用は仕入れの登録から決まるので、ここでは 0）
    expect(row).toMatchObject({ units: 1, est: 170200, actual: 150000, diff: -20200 });
    const part = v.parts.find((p) => p.name === "RTX 5070")!;
    // その月に入荷した2つ：(80,000 + 83,000) / 2 ＝ 81,500、見込み 88,000
    expect(part).toMatchObject({ count: 2, estUnitEx: 88000, avgActual: 81500, diff: -6500 });
    expect((await getVariance("2026-10"))!.rows.find((r) => r.skuId === skuId)).toBeUndefined();
    const trend = await getVarianceTrend(new Date("2026-12-02T00:00:00Z"));
    expect(trend).toHaveLength(12);
    expect(trend.at(-2)!.month).toBe("2026-11");
    expect(trend.at(-2)!.units).toBeGreaterThanOrEqual(1);
  });

  it("毎月初めの ToDo は月に1回", async () => {
    const now = new Date("2026-12-02T00:00:00Z");
    expect(await ensureVarianceTask(now)).toBe(true);
    expect(await ensureVarianceTask(now)).toBe(false);
    const [t] = await query<{ title: string; role_code: string }>(`SELECT title, role_code FROM core.tasks WHERE source_ref = 'listing-variance:2026-11'`);
    expect(t).toEqual({ title: "2026年11月の見込みと実績の差を確認する", role_code: "ceo" });
  });
});
