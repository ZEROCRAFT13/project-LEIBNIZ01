// 仕入れの記録がない部品を在庫に入れる（テスト用 DB。部品はダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { getValuation } from "@/lib/inventory";
import { addManualStock, cancelManualStock, getStockModel, listManualStock, lookupModel } from "@/lib/manual-stock";
import { createPurchase } from "@/lib/purchasing";

const JAN_FAN = "4900000000993";
const JAN_NEW = "4900000000986";
let owner: number;
let fan: number;
let ssd: number;

const model = async (modelNo: string, serial: boolean, jan: string | null) =>
  withActor({ kind: "system" }, async (c) =>
    (await c.query<{ id: number }>(
      `INSERT INTO core.part_models (category, maker, model_no, name, jan_code, serial_required) VALUES ('other', 'TEST', $1, $2, $3, $4) RETURNING id`,
      [modelNo, `手持ち ${modelNo}`, jan, serial],
    )).rows[0].id,
  );
const add = (modelId: number, x: Record<string, unknown> = {}) => addManualStock(owner, { modelId, reason: "old_parts", cost: "800", ...x });
const itemsOf = (id: number) => query<{ serial: string | null; cost: number; line: number | null }>(
  `SELECT serial_no AS serial, cost_excl_tax + alloc_cost AS cost, purchase_line_id AS line FROM core.part_items WHERE part_model_id = $1 ORDER BY id`, [id]);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  fan = await model("MS-FAN", false, JAN_FAN);
  ssd = await model("MS-SSD", true, null);
});
afterAll(async () => {
  await getPool().end();
});

describe("型番を探す", () => {
  it("JAN・型番の一部で探せる。知らない JAN は覚える候補にする", async () => {
    expect(await lookupModel(JAN_FAN)).toMatchObject({ modelId: fan });
    expect((await lookupModel("test ms-")).hits.map((h) => h.id)).toEqual([fan, ssd]);
    expect(await lookupModel(JAN_NEW)).toMatchObject({ modelId: null, jan: JAN_NEW });
    expect(await lookupModel("ない型番%")).toMatchObject({ modelId: null, hits: [] });
  });
});

describe("在庫に入れる", () => {
  it("数で入れると、在庫の評価は原価 × 数だけ増え、仕入れは増えない", async () => {
    const purchases = () => query<{ n: number }>("SELECT count(*)::int AS n FROM core.purchases");
    const [before, n] = [(await getValuation()).categories.parts.actual, await purchases()];
    expect(await add(fan, { cost: "１,200", qty: "3" })).toMatchObject({ ok: true });
    expect((await getValuation()).categories.parts.actual - before).toBe(3600);
    expect(await purchases()).toEqual(n);
    expect(await itemsOf(fan)).toEqual(Array(3).fill({ serial: null, cost: 1200, line: null }));
    expect((await listManualStock())[0]).toMatchObject({ qty: 3, unitCost: 1200, costSource: "manual", reason: "old_parts", cancelled: false });
  });

  it("原価が空・マイナス・小数、数が0、理由なしは断る。0円は入れられる", async () => {
    for (const bad of [{ cost: "" }, { cost: "-1" }, { cost: "1.5" }, { cost: "10000001" }, { qty: "0" }, { qty: "" }, { qty: "1000" }, { reason: "" }, { reason: "toString" }]) {
      expect(await add(fan, { qty: "1", ...bad }), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
    expect(await itemsOf(fan)).toHaveLength(3);
    expect(await add(fan, { qty: "1", cost: "0" })).toMatchObject({ ok: true });
  });

  it("シリアルのある部品は1個ずつ。同じシリアルは2回入らず、登録も残らない。JAN を覚える", async () => {
    expect(await add(ssd, { serial: "ms-1", jan: JAN_NEW })).toMatchObject({ ok: true });
    const n = (await listManualStock()).length;
    expect(await add(ssd, { serial: "MS-1" })).toMatchObject({ ok: false });
    expect(await add(ssd, { serial: "" })).toMatchObject({ ok: false });
    expect(await add(ssd, { serial: JAN_NEW })).toMatchObject({ ok: false });
    expect(await add(ssd, { serial: JAN_FAN })).toMatchObject({ ok: false, digitsHint: true });
    expect((await listManualStock()).length).toBe(n);
    expect(await add(ssd, { serial: JAN_FAN, digitsOnly: "on" })).toMatchObject({ ok: true });
    expect(await lookupModel(JAN_NEW)).toMatchObject({ modelId: ssd });
    expect((await lookupModel("ms-1")).message).toContain("もう登録されています");
  });

  it("まだ在庫に入れていない仕入れがあれば、別の部品だと印を付けるまで断る。原価は直近の仕入れを出す", async () => {
    const id = await createPurchase(owner, {
      supplierId: 1, orderNo: "MS-ORDER", orderedOn: "2026-12-20", paymentMethod: "card", total: 2200, tax: 200,
      lines: [{ partModelId: fan, description: "手持ち MS-FAN", qty: 2, unitPrice: 1100 }],
    });
    expect(await getStockModel(fan)).toMatchObject({ inStock: 4, lastCost: 1000, open: [{ id, remaining: 2 }] });
    expect(await add(fan, { qty: "1", cost: "1000" })).toMatchObject({ ok: false });
    expect(await add(fan, { qty: "1", cost: "1000", separate: "on" })).toMatchObject({ ok: true });
    expect((await listManualStock())[0]).toMatchObject({ costSource: "last_purchase" });
    expect((await getStockModel(fan))?.open).toMatchObject([{ remaining: 2 }]);
  });
});

describe("取り消す", () => {
  it("全部が在庫に残っていれば、在庫から外れて記録は残る。2回は取り消せない", async () => {
    const [e] = await listManualStock();
    expect(await cancelManualStock(owner, e.id)).toMatchObject({ ok: true });
    expect(await itemsOf(fan)).toHaveLength(4);
    expect((await listManualStock())[0]).toMatchObject({ id: e.id, cancelled: true });
    expect(await cancelManualStock(owner, e.id)).toMatchObject({ ok: false });
  });

  it("1個でも使っていたら断り、残りの部品も消えない", async () => {
    const e = (await listManualStock()).find((x) => x.qty === 3)!;
    await withActor({ kind: "system" }, (c) =>
      c.query(`UPDATE core.part_items SET status = 'scrapped' WHERE id = (SELECT min(id) FROM core.part_items WHERE manual_entry_id = $1)`, [e.id]),
    );
    expect(await cancelManualStock(owner, e.id)).toMatchObject({ ok: false });
    expect(await itemsOf(fan)).toHaveLength(4);
  });
});
