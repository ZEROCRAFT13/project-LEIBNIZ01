// 出品から機種を作る（テスト用 DB。出品・型番はすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSkusFromProposals, listSkuProposals } from "@/lib/amazon/listing-skus";
import { getPool, query, withActor } from "@/lib/db";

let owner = 0;
let gpu = 0;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await withActor({ kind: "system" }, async (c) => {
    // ほかのテストの出品は、ここでは見ない
    await c.query(`UPDATE core.amazon_report_listings SET gone_at = now() WHERE gone_at IS NULL AND seller_sku NOT LIKE 'LSK-%'`);
    gpu = (
      await c.query<{ id: number }>(
        `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('gpu', 'TESTLSK', 'LSK-3050', 'GeForce RTX 3050 6GB テスト', true) RETURNING id`,
      )
    ).rows[0].id;
    await c.query(
      `INSERT INTO core.amazon_report_listings (seller_sku, asin, item_name, fulfillment, status, price, quantity, seen_at) VALUES
       ('LSK-A', 'B0LSKTEST1', 'ゲーミングPC Ryzen 5 5500 16GB RTX3050 512GB SSD', 'fba', 'Active', 115000, NULL, now()),
       ('LSK-A-M', 'B0LSKTEST2', 'ゲーミングPC Ryzen 5 5500 16GB RTX3050 512GB SSD', 'fbm', 'Active', 119800, 3, now()),
       ('LSK-OFF', 'B0LSKTEST3', 'ゲーミングPC Ryzen 7 5700X 32GB RTX4060 1TB', 'fba', 'Inactive', 150000, NULL, now()),
       ('LSK-PARENT', 'B0LSKTEST4', 'ゲーミングPC 親', 'fbm', 'Active', NULL, NULL, now()),
       ('LSK-POUCH', 'B0LSKTEST5', 'ダミーポーチ 収納', 'fba', 'Active', 1200, NULL, now()),
       ('LSK-SIM', 'B0LSKTEST6', 'ゲーミングPC Core i5-12400F 16GB RTX4060 1TB', 'fba', 'Active', 139800, NULL, now())`,
    );
    await c.query(`INSERT INTO core.skus (code, name, list_price) VALUES ('LSK-OLD', 'ゲーミングPC Core i5-12400F / RTX 4060 / メモリ16GB / SSD 1TB', 139800)`);
  });
});
afterAll(async () => {
  await getPool().end();
});

describe("出品から機種を作る", () => {
  it("案：販売中・親でないもの。同じ構成の FBA と自社出荷は1つ", async () => {
    const ps = (await listSkuProposals()).filter((p) => p.key.startsWith("LSK-"));
    expect(ps.map((p) => p.key)).toEqual(["LSK-A,LSK-A-M", "LSK-SIM", "LSK-POUCH"]);
    expect(ps[0].slots.find((s) => s.slot === "GPU")?.partModelIds).toEqual([gpu]);
    expect(ps[1].similar).toBe("LSK-OLD");
  });

  it("まとめて作る：似た機種がある案は作らない。構成・出品・出荷方法も入る", async () => {
    const r = await createSkusFromProposals(owner);
    expect(r.message).toContain("似た機種がある 1 件は作っていません");
    const [k] = await query<{ id: number; name: string; list_price: number; kind: string; amazon_fulfillment: string; fbm_stock_target: number }>(
      `SELECT id::int AS id, name, list_price::int AS list_price, kind, amazon_fulfillment, fbm_stock_target FROM core.skus WHERE code = 'LSK-A'`,
    );
    expect(k).toMatchObject({ name: "ゲーミングPC Ryzen 5 5500 / RTX 3050 / メモリ16GB / SSD 512GB", list_price: 115000, kind: "pc", amazon_fulfillment: "both", fbm_stock_target: 0 });
    const slots = await query<{ slot: string; n: number }>(
      `SELECT s.slot, (SELECT count(*)::int FROM core.sku_slot_options o WHERE o.slot_id = s.id) AS n FROM core.sku_slots s WHERE s.sku_id = $1 ORDER BY s.sort_order`,
      [k.id],
    );
    expect(slots).toEqual([
      { slot: "CPU", n: 0 },
      { slot: "GPU", n: 1 },
      { slot: "MEMORY", n: 0 },
      { slot: "SSD", n: 0 },
    ]);
    const ls = await query<{ fulfillment: string; seller_sku: string }>(`SELECT fulfillment, seller_sku FROM core.amazon_listings WHERE sku_id = $1 ORDER BY fulfillment`, [k.id]);
    expect(ls).toEqual([
      { fulfillment: "fba", seller_sku: "LSK-A" },
      { fulfillment: "fbm", seller_sku: "LSK-A-M" },
    ]);
    const [pouch] = await query<{ kind: string; slots: number }>(
      `SELECT kind, (SELECT count(*)::int FROM core.sku_slots s WHERE s.sku_id = k.id) AS slots FROM core.skus k WHERE code = 'LSK-POUCH'`,
    );
    expect(pouch).toEqual({ kind: "parts", slots: 0 });
  });

  it("作った出品は案から消える。似た機種の案は1件ずつなら作れる", async () => {
    let ps = (await listSkuProposals()).filter((p) => p.key.startsWith("LSK-"));
    expect(ps.map((p) => p.key)).toEqual(["LSK-SIM"]);
    expect(await createSkusFromProposals(owner, ["LSK-SIM"])).toMatchObject({ ok: true, message: "1件の機種を作りました。" });
    ps = (await listSkuProposals()).filter((p) => p.key.startsWith("LSK-"));
    expect(ps).toEqual([]);
    expect(await createSkusFromProposals(owner, ["LSK-SIM"])).toMatchObject({ ok: false });
  });
});
