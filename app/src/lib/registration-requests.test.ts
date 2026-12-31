// 人が確かめる製品登録（テスト用 DB・ダミーデータ）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { registerProduct } from "@/lib/registration";
import { decideRequest, listOpenRequests, myStatus, myUnitId, oldLabelUnitId, requestRegistration } from "@/lib/registration-requests";

const DAY = 86_400_000;
const jst = (ago: number) => new Date(Date.now() + 9 * 3_600_000 - ago * DAY).toISOString().slice(0, 10);
const sys = <T>(fn: Parameters<typeof withActor<T>>[1]) => withActor({ kind: "system" }, fn);
const customers: number[] = [];
let owner = { kind: "user" as const, userId: 0 };
let seq = 0;
async function unit(oldLabel = false) {
  const no = `ZB-2702-${String(++seq).padStart(4, "0")}`;
  await sys((c) =>
    c.query(
      `INSERT INTO core.units (mgmt_no, sku_id, status, shipped_at, ship_destination, label_printed_at) SELECT $1, id, 'at_fba', now() - interval '60 days', 'fba', now() - interval '61 days' FROM core.skus WHERE code = 'ZB-G5070-R7'`, [no]),
  );
  if (!oldLabel) await sys((c) => c.query(`UPDATE core.units SET label_printed_serial = product_serial WHERE mgmt_no = $1`, [no]));
  const [u] = await query<{ id: number; serial: string }>(`SELECT id, product_serial AS serial FROM core.units WHERE mgmt_no = $1`, [no]);
  return { no, ...u };
}
const ship = (orderNo: string, ago: number, sku = "ZB-G5070-R7-FBA") =>
  sys((c) => c.query(`INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ($1, $2, now() - make_interval(days => $3), 1)`, [orderNo, sku, ago]));
const order = (n: number) => `503-1000000-${String(n).padStart(7, "0")}`;
const openOf = async (no: string) => (await listOpenRequests()).filter((q) => q.mgmtNo === no);
const reg = async (id: number) =>
  (await query(`SELECT r.customer_id AS customer, r.verification, w.warranty_start AS start, w.warranty_extension AS ext FROM core.product_registrations r JOIN core.v_unit_warranty w ON w.unit_id = r.unit_id WHERE r.unit_id = $1`, [id]))[0];
const setOpen = (v: string | null) => sys((c) => c.query(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'registration_open_date'`, [JSON.stringify(v)]));

beforeAll(async () => {
  for (let i = 0; i < 6; i++) customers.push((await sys((c) => c.query<{ id: number }>(`INSERT INTO core.customers (is_corporate) VALUES (false) RETURNING id`))).rows[0].id);
  owner = { kind: "user", userId: (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id };
  await setOpen(jst(10));
});
afterAll(async () => {
  await getPool().end();
});

describe("人が確かめる製品登録", () => {
  it("申し込みは1つだけ受けて ToDo を作る。認めるまで登録しない。断ると何も変わらない", async () => {
    const u = await unit();
    expect((await requestRegistration(customers[0], u.no, "7KQ2M9XH4RTA", "gift", "")).ok).toBe(false);
    expect((await requestRegistration(customers[0], u.no, u.serial, "ほしいから", "")).ok).toBe(false);
    expect((await requestRegistration(customers[0], u.no, u.serial, "gift", "123")).ok).toBe(false);
    expect((await requestRegistration(customers[0], u.no, u.serial, "gift", "")).ok).toBe(true);
    expect((await requestRegistration(customers[0], u.no, u.serial, "gift", "")).ok).toBe(true);
    const [q, ...rest] = await openOf(u.no);
    expect([q.reason, q.orderNo, q.shippedOn, q.registeredByOther, rest.length]).toEqual(["gift", null, null, false, 0]);
    expect(await reg(u.id)).toBeUndefined();
    const task = () => query<{ status: string; role_code: string }>(`SELECT status, role_code FROM core.tasks WHERE source_ref = $1`, [`registration-request:${q.id}`]);
    expect(await task()).toEqual([{ status: "todo", role_code: "support" }]);
    expect((await decideRequest(owner, q.id, { approve: false, note: " " })).ok).toBe(false); // 理由が要る
    expect((await decideRequest(owner, q.id, { approve: false, note: "写真がちがう" })).ok).toBe(true);
    expect((await task())[0].status).toBe("done");
    expect(await reg(u.id)).toBeUndefined();
    expect(await myStatus(customers[0], u.id)).toEqual({ mine: false, request: "rejected" });
    expect(await myStatus(customers[1], u.id)).toEqual({ mine: false, request: "none" }); // ほかの人の申し込みは見えない
    expect((await decideRequest(owner, q.id, { approve: true, note: "x", shipDate: jst(5) })).ok).toBe(false); // もう決まった
  });

  it("注文が分からなければ、確かめた発送日から数える。発送日の範囲と期限も見る", async () => {
    const u = await unit();
    await requestRegistration(customers[1], u.no, u.serial, "no_order_no", "");
    const [q] = await openOf(u.no);
    const approve = (x: object) => decideRequest(owner, q.id, { approve: true, note: "納品書の写真で確認", ...x });
    for (const bad of [{}, { shipDate: "2027-02-30" }, { shipDate: jst(-1) }, { shipDate: jst(61) }, { orderNo: "12" }]) expect((await approve(bad)).ok).toBe(false);
    expect(await reg(u.id)).toBeUndefined();
    expect((await approve({ shipDate: jst(20) })).ok).toBe(true); // 公開日より前なので、公開日から1か月
    expect(await reg(u.id)).toEqual({ customer: customers[1], verification: "verified", start: jst(20), ext: "180 days" });
    expect((await requestRegistration(customers[1], u.no, u.serial, "gift", "")).message).toContain("もう登録");
  });

  it("期限を過ぎてからの申し込みは、認められない", async () => {
    await setOpen(jst(50));
    const u = await unit();
    await requestRegistration(customers[1], u.no, u.serial, "gift", "");
    const [q] = await openOf(u.no);
    const r = await decideRequest(owner, q.id, { approve: true, note: "確認", shipDate: jst(40) });
    expect([r.ok, r.message.includes("期限")]).toEqual([false, true]);
    expect(await openOf(u.no)).toHaveLength(1);
    await setOpen(jst(10));
  });

  it("古いシール：製品シリアルなしで申し込める。注文番号を照らして認めると、注文と結びつく", async () => {
    const [old, now] = [await unit(true), await unit()];
    expect([await oldLabelUnitId(old.no), await oldLabelUnitId(now.no), await oldLabelUnitId("ZB-9999-9999")]).toEqual([old.id, null, null]);
    expect((await requestRegistration(customers[2], now.no, null, "old_label", "")).ok).toBe(false);
    expect((await requestRegistration(customers[2], old.no, null, "old_label", order(1))).ok).toBe(true);
    const [q] = await openOf(old.no);
    expect([q.oldLabel, q.orderNo]).toEqual([true, order(1)]);
    const approve = (x: object) => decideRequest(owner, q.id, { approve: true, note: "本体の写真で確認", ...x });
    expect((await approve({ orderNo: order(1) })).message).toContain("まだ届いていません");
    await ship(order(2), 5, "ZB-G5060-R5-FBA");
    expect((await approve({ orderNo: order(2) })).message).toContain("合いません");
    await ship(order(1), 5);
    expect((await approve({ orderNo: order(1) })).ok).toBe(true);
    expect(await reg(old.id)).toMatchObject({ customer: customers[2], start: jst(5) });
    // 登録した本人だけが、製品シリアルなしで開ける
    expect([await myUnitId(customers[2], old.no), await myUnitId(customers[0], old.no), await myUnitId(customers[2], now.no)]).toEqual([old.id, null, null]);
    expect(await query(`SELECT ou.link_method, u.status FROM core.order_units ou JOIN core.units u ON u.id = ou.unit_id WHERE ou.unit_id = $1`, [old.id])).toEqual([{ link_method: "product_registration", status: "shipped" }]);
  });

  it("譲り受けた：認めると登録した人だけが替わり、延びた保証と起算日は変わらない", async () => {
    const u = await unit();
    await ship(order(3), 5);
    expect(await registerProduct(customers[3], u.no, u.serial, order(3))).toBe("registered");
    await sys((c) => c.query(`UPDATE core.settings SET value = '"12 months"' WHERE key = 'warranty_extension'`));
    expect((await requestRegistration(customers[4], u.no, u.serial, "transfer", "")).ok).toBe(true);
    const [q] = await openOf(u.no);
    expect(q.registeredByOther).toBe(true);
    expect((await decideRequest(owner, q.id, { approve: true, note: "譲渡を確認" })).message).toContain("移しました");
    expect(await reg(u.id)).toEqual({ customer: customers[4], verification: "verified", start: jst(5), ext: "180 days" });
    await sys((c) => c.query(`UPDATE core.settings SET value = '"180 days"' WHERE key = 'warranty_extension'`));
  });

  it("申し込んだあとに注文番号で登録できたら、申し込みと ToDo を閉じる", async () => {
    const u = await unit();
    await ship(order(4), 5);
    await requestRegistration(customers[5], u.no, u.serial, "no_order_no", "");
    const [q] = await openOf(u.no);
    expect(await registerProduct(customers[5], u.no, u.serial, order(4))).toBe("registered");
    expect(await openOf(u.no)).toEqual([]);
    expect(await query(`SELECT status FROM core.tasks WHERE source_ref = $1`, [`registration-request:${q.id}`])).toEqual([{ status: "done" }]);
  });

  it("1人が1日に申し込めるのは5つまで", async () => {
    const r: boolean[] = [];
    for (let i = 0; i < 5; i++) {
      const u = await unit();
      r.push((await requestRegistration(customers[5], u.no, u.serial, "other", "")).ok);
    }
    expect(r).toEqual([true, true, true, true, false]); // 前のテストの1つと合わせて5つ
  });
});
