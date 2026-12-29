// お客様の製品登録（テスト用 DB・ダミーデータ）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { createFbmOrder, linkUnit } from "@/lib/fbm";
import { registerProduct, settlePendingRegistrations } from "@/lib/registration";

const sys = <T>(fn: Parameters<typeof withActor<T>>[1]) => withActor({ kind: "system" }, fn);
const NOW = new Date("2027-01-20T03:00:00Z");
const SKU = "ZB-G5070-R7-FBA";
const customers: number[] = [];
let seq = 0;
/** FBA の倉庫に送った個体を1台足す */
async function fbaUnit(sku = "ZB-G5070-R7") {
  const no = `ZB-2701-${String(++seq).padStart(4, "0")}`;
  await sys((c) =>
    c.query(`INSERT INTO core.units (mgmt_no, sku_id, status, shipped_at, ship_destination) SELECT $1, id, 'at_fba', '2026-12-20 10:00+09', 'fba' FROM core.skus WHERE code = $2`, [no, sku]),
  );
  const [u] = await query<{ id: number; serial: string }>(`SELECT id, product_serial AS serial FROM core.units WHERE mgmt_no = $1`, [no]);
  return { no, ...u };
}
const ship = (orderNo: string, at: string, qty = 1, sku = SKU) =>
  sys((c) => c.query(`INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ($1, $2, $3, $4)`, [orderNo, sku, at, qty]));
const order = (n: number) => `503-0000000-${String(n).padStart(7, "0")}`;
const reg = (u: { no: string; serial: string }, orderNo: unknown, who = 0, now = NOW) => registerProduct(customers[who], u.no, u.serial, orderNo, now);
const state = async (id: number) =>
  (await query<Record<string, unknown>>(
    `SELECT r.verification, r.customer_id AS customer, w.warranty_end AS "end" FROM core.product_registrations r JOIN core.v_unit_warranty w ON w.unit_id = r.unit_id WHERE r.unit_id = $1`, [id]))[0];
const setOpen = (v: string | null) => sys((c) => c.query(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'registration_open_date'`, [JSON.stringify(v)]));

beforeAll(async () => {
  for (let i = 0; i < 12; i++) {
    const [r] = (await sys((c) => c.query<{ id: number }>(`INSERT INTO core.customers (is_corporate) VALUES (false) RETURNING id`))).rows;
    customers.push(r.id);
  }
});
afterAll(async () => {
  await getPool().end();
});

describe("お客様の製品登録", () => {
  it("公開日を入れるまで、また公開日の前は、受け付けない", async () => {
    const u = await fbaUnit();
    await ship(order(1), "2027-01-15 10:00+09");
    expect(await reg(u, order(1))).toBe("closed");
    await setOpen("2027-01-21");
    expect(await reg(u, order(1))).toBe("closed");
    await setOpen("2027-01-10");
    expect(await state(u.id)).toBeUndefined();
  });

  it("FBA：注文番号・機種・台数が合えば、注文を作って結びつけ、保証が延びる。金額と注文日は埋めない", async () => {
    const u = await fbaUnit();
    await ship(order(2), "2027-01-15 01:00+09");
    expect(await reg(u, "５０３ 0000000 0000002")).toBe("registered");
    // 2027-01-15 ＋ 12か月 ＋ 180日
    expect(await state(u.id)).toEqual({ verification: "verified", customer: customers[0], end: "2028-07-13" });
    const [o] = await query(`SELECT is_fba, status, source, ordered_at, total_amount, customer_id FROM core.orders WHERE external_order_no = $1`, [order(2)]);
    expect(o).toEqual({ is_fba: true, status: "shipped", source: "fba_shipment", ordered_at: null, total_amount: null, customer_id: null });
    expect(await query(`SELECT status, shipped_at FROM core.units WHERE id = $1`, [u.id])).toEqual([{ status: "shipped", shipped_at: new Date("2026-12-20T01:00:00Z") }]);
    expect(await reg(u, "ちがう番号")).toBe("registered"); // 同じ人がもう一度開いても変わらない
    expect(await reg(u, order(2), 1)).toBe("needs_person"); // 別の人
  });

  it("製品シリアルがちがえば、個体があるかも教えない。注文番号の形がちがえば聞き直す", async () => {
    const u = await fbaUnit();
    expect(await reg({ no: u.no, serial: "7KQ2M9XH4RTA" }, order(2))).toBe("not_found");
    expect(await registerProduct(customers[0], { toString: () => u.no }, u.serial, order(2), NOW)).toBe("not_found");
    expect(await reg(u, "123")).toBe("order_required");
  });

  it("台数を超えない。あとから発送された分は足せる。同時に登録しても1台だけ通る", async () => {
    const [a, b, d] = [await fbaUnit(), await fbaUnit(), await fbaUnit()];
    await ship(order(3), "2027-01-15 10:00+09");
    expect((await Promise.all([reg(a, order(3), 1), reg(b, order(3), 2)])).sort()).toEqual(["mismatch", "registered"]);
    await ship(order(3), "2027-01-16 10:00+09");
    const rest = (await state(a.id)) ? b : a;
    expect(await reg(rest, order(3), 3)).toBe("registered");
    expect(await reg(d, order(3), 3)).toBe("mismatch");
  });

  it("機種がちがう・自社出荷の注文・取り消した注文は、どれも同じ「合わない」", async () => {
    const u = await fbaUnit();
    await ship(order(4), "2027-01-15 10:00+09", 1, "ZB-G5060-R5-FBA");
    expect(await reg(u, order(4), 4)).toBe("mismatch");
    await ship(order(5), "2027-01-15 10:00+09");
    await sys((c) => c.query(`INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount) VALUES ('amazon', $1, false, now(), 1)`, [order(5)]));
    expect(await reg(u, order(5), 4)).toBe("mismatch");
    await ship(order(6), "2027-01-15 10:00+09");
    await sys((c) => c.query(`INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount, status, cancel_reason) VALUES ('amazon', $1, true, now(), 1, 'cancelled', 'テスト')`, [order(6)]));
    expect(await reg(u, order(6), 4)).toBe("mismatch");
  });

  it("5回続けて合わなければ1時間止める。別の人の番号でも、別の個体でも続けられない", async () => {
    const [u, v] = [await fbaUnit(), await fbaUnit()];
    await ship(order(7), "2027-01-15 10:00+09");
    for (let i = 0; i < 5; i++) expect(await reg(u, order(4), 5)).toBe("mismatch");
    expect(await reg(u, order(7), 5)).toBe("too_many");
    expect(await reg(u, order(7), 6)).toBe("too_many");
    expect(await reg(v, order(7), 5)).toBe("too_many");
    expect(await reg(u, order(7), 5, new Date(NOW.getTime() + 61 * 60_000))).toBe("registered");
  });

  it("期限は出荷日から1か月。公開前の出荷は、公開日から1か月", async () => {
    const [a, b, d] = [await fbaUnit(), await fbaUnit(), await fbaUnit()];
    await ship(order(8), "2027-01-12 23:59+09");
    expect(await reg(a, order(8), 7, new Date("2027-02-12T15:00:00Z"))).toBe("expired"); // 日本時間の 2/13 0:00
    expect(await state(a.id)).toBeUndefined();
    expect(await reg(a, order(8), 7, new Date("2027-02-12T14:59:00Z"))).toBe("registered");
    await ship(order(9), "2026-10-01 10:00+09", 2);
    expect(await reg(b, order(9), 7, new Date("2027-02-10T03:00:00Z"))).toBe("registered");
    expect(await reg(d, order(9), 7, new Date("2027-02-11T03:00:00Z"))).toBe("expired");
  });

  it("発送の記録がまだなら「確認中」で受け、届いたら申し込んだ日で決める", async () => {
    const [ok, late, bad, wait] = [await fbaUnit(), await fbaUnit(), await fbaUnit(), await fbaUnit()];
    const units = [ok, late, bad, wait];
    for (const [i, u] of units.entries()) expect(await reg(u, order(20 + i), 8 + i)).toBe("pending");
    expect((await state(ok.id)).end).toBeNull();
    expect(await reg(ok, order(20), 0)).toBe("needs_person"); // 確認中の間に、別の人が横から登録できない
    // 注文番号を入れ直しても、申し込んだ日は変わらない
    expect(await reg(ok, order(30), 8, new Date("2027-02-20T03:00:00Z"))).toBe("pending");
    await ship(order(30), "2027-01-18 10:00+09");
    await ship(order(21), "2026-12-01 10:00+09");
    await setOpen("2026-12-01"); // late の期限は 2027-01-01
    await ship(order(22), "2027-01-18 10:00+09", 1, "ZB-G5060-R5-FBA");
    expect(await settlePendingRegistrations(new Date("2027-02-21T03:00:00Z"))).toEqual({ registered: 1, failed: 2, waiting: 1 });
    expect(await state(ok.id)).toMatchObject({ verification: "verified", end: "2028-07-16" });
    expect((await state(late.id)).verification).toBe("failed");
    expect((await state(bad.id)).verification).toBe("failed");
    // 3日たっても届かないものは ToDo になり、決まったら閉じる
    const tasks = () => query(`SELECT role_code, status FROM core.tasks WHERE source_ref LIKE 'registration:%'`);
    expect(await tasks()).toEqual([{ role_code: "support", status: "todo" }]);
    await settlePendingRegistrations(new Date("2027-02-21T04:00:00Z"));
    expect(await tasks()).toHaveLength(1);
    await ship(order(23), "2027-01-19 10:00+09");
    expect(await settlePendingRegistrations(new Date("2027-02-21T05:00:00Z"))).toEqual({ registered: 1, failed: 0, waiting: 0 });
    expect(await tasks()).toEqual([{ role_code: "support", status: "done" }]);
    // 合わなかった登録は、正しい番号でやり直せる
    await ship(order(24), "2027-01-19 10:00+09");
    expect(await reg(bad, order(24), 10, new Date("2027-01-22T03:00:00Z"))).toBe("registered");
    await setOpen("2027-01-10");
  });

  it("問い合わせで先に結びつけた FBA の個体は、その注文番号だけが合う", async () => {
    await setOpen("2026-09-20");
    const [u] = await query<{ no: string; serial: string }>(`SELECT mgmt_no AS no, product_serial AS serial FROM core.units WHERE mgmt_no = 'ZB-2609-0102'`);
    const at = new Date("2026-10-05T03:00:00Z");
    expect(await reg(u, "250-7712045-0003390", 0, at)).toBe("mismatch");
    expect(await reg(u, "250-5550101-0000102", 0, at)).toBe("registered");
    await setOpen("2027-01-10");
  });

  it("自社から出した個体は、注文番号なしで登録できる。まだ出していなければ受けない", async () => {
    const [owner] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
    const [sku] = await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5070-R7'");
    const u = await fbaUnit();
    await sys((c) => c.query(`UPDATE core.units SET status = 'ready', shipped_at = NULL, ship_destination = NULL WHERE id = $1`, [u.id]));
    expect(await reg(u, order(2))).toBe("not_shipped");
    const o = await createFbmOrder(owner.id, { orderNo: order(40), orderedAt: new Date(), shipBy: null, skuId: sku.id, qty: 1, totalAmount: 100, note: null });
    if (!o.ok) throw new Error(o.message);
    expect(await linkUnit(owner.id, o.id!, u.no)).toMatchObject({ ok: true });
    await sys(async (c) => {
      await c.query(`UPDATE core.order_units SET tracking_no = '1234567890' WHERE unit_id = $1`, [u.id]);
      await c.query(`UPDATE core.orders SET status = 'shipped', shipped_at = '2027-01-18 10:00+09', carrier = 'yamato' WHERE external_order_no = $1`, [order(40)]);
    });
    expect(await reg(u, undefined, 0, new Date("2027-02-19T03:00:00Z"))).toBe("expired");
    expect(await reg(u, undefined)).toBe("registered");
    expect(await state(u.id)).toMatchObject({ verification: "not_required", end: "2028-07-16" });
  });
});
