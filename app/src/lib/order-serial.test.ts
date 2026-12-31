// 届いた製品のシリアルの確認（ダミーデータの DB に対して）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orderProgress } from "@/lib/allocations";
import { startUnit } from "@/lib/assembly";
import { getPool, query } from "@/lib/db";
import { confirmDirectOrder, createDirectOrder } from "@/lib/direct";
import { linkUnit, markFbmShipped, setOrderTracking, updateFbmOrderInfo } from "@/lib/fbm";
import { confirmSerial, SERIAL_MISS } from "@/lib/order-serial";

let owner: number;
let sato: number;
let sku: number;
let order: number;
let unit: string;
const serialOf = async (no: string) => (await query<{ s: string }>("SELECT product_serial AS s FROM core.units WHERE mgmt_no = $1", [no]))[0].s;
const tasks = () => query<{ description: string }>("SELECT description FROM core.tasks WHERE source_ref = $1", [`order-serial:${order}`]);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  sato = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'sato@zerobit.example'"))[0].id;
  sku = (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'"))[0].id;
  order = ((await createDirectOrder(owner, { orderNo: "SN-1", orderedAt: new Date(), shipBy: null, skuId: sku, qty: 1, totalAmount: 1000, note: null })) as { id: number }).id;
  await confirmDirectOrder(owner, order);
  unit = await startUnit(sato, sku);
  await query(`UPDATE core.units SET status = 'ready', assembled_at = now(), inspected_at = now() WHERE mgmt_no = $1`, [unit]);
  await linkUnit(owner, order, unit);
  await setOrderTracking(owner, order, unit, "1234-5678-9012");
  await updateFbmOrderInfo(owner, order, { carrier: "yamato", note: null });
});
afterAll(async () => {
  await getPool().end();
});

describe("届いた製品のシリアル", () => {
  it("発送する前は、合っていても確定しない", async () => {
    expect(await confirmSerial(order, await serialOf(unit))).toMatchObject({ ok: false });
    expect(await markFbmShipped(owner, order)).toMatchObject({ ok: true });
  });

  it("別の個体のシリアルなら確定せず、取り違えのおそれを社内に知らせる（お客様には教えない）", async () => {
    const other = await startUnit(sato, sku);
    const r = await confirmSerial(order, await serialOf(other));
    expect(r).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toContain(other);
    expect((await tasks())[0].description).toContain(other);
    expect((await orderProgress(order))[0].confirmedAt).toBeNull();
  });

  it("本人が入れたシリアルが合えば確定する。区切りや小文字でもよい。2回入れても同じ", async () => {
    const s = await serialOf(unit);
    expect(await confirmSerial(order, "短い")).toMatchObject({ ok: false });
    expect(await confirmSerial(order, `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`.toLowerCase())).toEqual({ ok: true, mgmtNo: unit });
    const at = (await orderProgress(order))[0].confirmedAt;
    expect(at).not.toBeNull();
    expect(await confirmSerial(order, s)).toEqual({ ok: true, mgmtNo: unit });
    expect((await orderProgress(order))[0].confirmedAt).toEqual(at);
  });

  it("続けて合わないと、その日は止める", async () => {
    await query("INSERT INTO core.order_serial_misses (order_id) SELECT $1 FROM generate_series(1, $2::int)", [order, SERIAL_MISS.perDay]);
    expect(await confirmSerial(order, await serialOf(unit))).toMatchObject({ ok: false, message: expect.stringContaining("しばらく止めています") });
  });
});
