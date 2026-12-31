// 引き当て（ダミーデータの DB に対して）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allocatableUnits, allocateNew, allocateUnit, orderProgress, releaseAllocation } from "@/lib/allocations";
import { listInProgress, scanPart, startUnit } from "@/lib/assembly";
import { getPool, query } from "@/lib/db";
import { confirmDirectOrder, createDirectOrder } from "@/lib/direct";
import { addUnitToShipment, createFbaShipment } from "@/lib/fba";
import { cancelFbmOrder, linkUnit, markFbmShipped, setOrderTracking, unlinkUnit, updateFbmOrderInfo } from "@/lib/fbm";
import { addSaleItemsByModel, createPartSale } from "@/lib/part-sales";

let owner: number;
let sato: number;
let sku: number;
let model: number;
const id = async (sql: string, p: unknown[] = []) => Number((await query<{ id: number }>(sql, p))[0].id);

async function order(no: string, qty = 1): Promise<number> {
  const r = (await createDirectOrder(owner, { orderNo: no, orderedAt: new Date(), shipBy: null, skuId: sku, qty, totalAmount: 1000 * qty, note: null })) as { id: number };
  await confirmDirectOrder(owner, r.id);
  return r.id;
}
const stock = (n: number) => query(`INSERT INTO core.part_items (part_model_id, cost_excl_tax) SELECT $1, 500 FROM generate_series(1, $2::int)`, [model, n]);

beforeAll(async () => {
  owner = await id("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  sato = await id("SELECT id FROM core.users WHERE email = 'sato@zerobit.example'");
  // 1枠だけの機種（シリアルのない部品2個で組む）
  sku = await id("INSERT INTO core.skus (code, name, amazon_fulfillment) VALUES ('ZB-ALLOC', '引き当てテスト', 'fba') RETURNING id");
  model = await id("INSERT INTO core.part_models (category, maker, model_no, name, jan_code, serial_required) VALUES ('memory', 'T', 'AL-MEM', 'テストメモリ', '4900000000996', false) RETURNING id");
  const slot = await id("INSERT INTO core.sku_slots (sku_id, slot, category, qty) VALUES ($1, 'MEMORY', 'memory', 2) RETURNING id", [sku]);
  await query("INSERT INTO core.sku_slot_options (slot_id, part_model_id) VALUES ($1, $2)", [slot, model]);
});
afterAll(async () => {
  await getPool().end();
});

describe("引き当て", () => {
  let a: number;
  let unit: string;

  it("部品がそろわなければ引き当てず、個体も作らない。そろえば確保する", async () => {
    a = await order("AL-1");
    expect((await orderProgress(a)).map((u) => u.stage)).toEqual(["confirmed"]);
    await stock(1);
    expect(await allocateNew(owner, a)).toMatchObject({ ok: false, message: expect.stringContaining("部品が足りない") });
    expect(await query("SELECT 1 FROM core.units WHERE sku_id = $1", [sku])).toEqual([]);
    await stock(1);
    expect(await allocateNew(owner, a)).toMatchObject({ ok: true });
    const [p] = await orderProgress(a);
    expect(p).toMatchObject({ stage: "allocated", unitStatus: "planned", held: 2, allocated: true });
    unit = p.mgmtNo!;
    expect(await allocateNew(owner, a)).toMatchObject({ ok: false });
    expect((await listInProgress())[0]).toMatchObject({ mgmtNo: unit, forOrder: true });
  });

  it("確保した部品は、ほかの個体にも、次の注文にも、部品の販売にも使えない", async () => {
    const other = await startUnit(sato, sku);
    expect(await scanPart(sato, other, "4900000000996")).toMatchObject({ kind: "error", message: expect.stringContaining(unit) });
    const b = await order("AL-2");
    expect(await allocateNew(owner, b)).toMatchObject({ ok: false });
    // 組立中の1台は、部品が足りなくても引き当てられる（足りないことを伝える）
    expect(await allocatableUnits(b)).toEqual([{ mgmtNo: other, status: "assembling" }]);
    expect(await allocateUnit(owner, b, other)).toMatchObject({ ok: true, message: expect.stringContaining("確保できなかった部品") });
    expect(await allocateUnit(owner, a, other)).toMatchObject({ ok: false });
    expect(await releaseAllocation(owner, b, other)).toMatchObject({ ok: true });
    const partner = await id("INSERT INTO core.suppliers (name, kind) VALUES ('テスト販売先', 'partner') RETURNING id");
    const sale = await createPartSale(owner, { partnerId: String(partner), soldOn: "2026-12-01", fee: "0", memo: "" }, "2026-12-31");
    expect(sale).toMatchObject({ ok: true });
    expect(await addSaleItemsByModel(owner, (sale as { id: number }).id, model, 1)).toMatchObject({ ok: false, message: expect.stringContaining("確保") });
  });

  it("引き当てた1台には付けられて、付けた分だけ確保が減る。別の注文・FBA には出せない", async () => {
    expect(await scanPart(sato, unit, "4900000000996")).toMatchObject({ kind: "installed" });
    expect((await orderProgress(a))[0]).toMatchObject({ stage: "assembling", held: 1 });
    expect(await scanPart(sato, unit, "4900000000996")).toMatchObject({ kind: "installed" });
    await query("UPDATE core.units SET status = 'ready', assembled_at = now(), inspected_at = now() WHERE mgmt_no = $1", [unit]);
    expect((await orderProgress(a))[0]).toMatchObject({ stage: "finishing", held: 0 });
    const c = await order("AL-3");
    expect(await linkUnit(owner, c, unit)).toMatchObject({ ok: false, message: expect.stringContaining("別の注文") });
    expect(await addUnitToShipment(owner, await createFbaShipment(owner), unit)).toMatchObject({ ok: false });
    await cancelFbmOrder(owner, c, "テスト");
  });

  it("引き当てとちがう個体は出せない。発送すると引き当ては終わり、発送済みになる", async () => {
    const spare = await startUnit(sato, sku);
    await query("UPDATE core.units SET status = 'ready', assembled_at = now(), inspected_at = now() WHERE mgmt_no = $1", [spare]);
    expect(await linkUnit(owner, a, spare)).toMatchObject({ ok: false, message: expect.stringContaining(unit) });
    expect(await linkUnit(owner, a, unit)).toMatchObject({ ok: true });
    expect(await releaseAllocation(owner, a, unit)).toMatchObject({ ok: false });
    await unlinkUnit(owner, a, unit);
    await linkUnit(owner, a, unit);
    await setOrderTracking(owner, a, unit, "1234-5678-9012");
    await updateFbmOrderInfo(owner, a, { carrier: "yamato", note: null });
    expect(await markFbmShipped(owner, a)).toMatchObject({ ok: true });
    expect(await orderProgress(a)).toMatchObject([{ stage: "shipped", mgmtNo: unit, trackingNo: "1234-5678-9012", allocated: false }]);
  });

  it("2台の注文は1台ずつ出る。取り消すと、確保も引き当ても終わる", async () => {
    await stock(4);
    const d = await order("AL-4", 2);
    await allocateNew(owner, d);
    expect((await orderProgress(d)).map((u) => u.stage)).toEqual(["allocated", "confirmed"]);
    await allocateNew(owner, d);
    expect((await orderProgress(d)).map((u) => u.stage)).toEqual(["allocated", "allocated"]);
    await cancelFbmOrder(owner, d, "テスト");
    expect(await query("SELECT 1 FROM core.v_part_holds WHERE part_model_id = $1", [model])).toEqual([]);
  });
});
