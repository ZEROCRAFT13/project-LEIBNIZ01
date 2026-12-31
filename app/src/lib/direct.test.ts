// 直販の注文（ダミーデータの DB に対して）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUnit } from "@/lib/assembly";
import { getPool, query } from "@/lib/db";
import { confirmDirectOrder, createDirectOrder, getDirectOrder, listDirectOrders, listDirectSkus, updateDirectOrder } from "@/lib/direct";
import { parseDirectOrderInput } from "@/lib/direct-calc";
import { cancelFbmOrder, getFbmOrder, linkUnit, listFbmOrders, markFbmShipped, markShipNotified, setOrderTracking, updateFbmOrderInfo } from "@/lib/fbm";
import { endPiiPool, piiQuery } from "@/lib/pii/db";
import { getOrderContact, saveOrderEmail } from "@/lib/pii/order-contact";
import { listOpenTasks } from "@/lib/tasks";
import { orderHref, orderNextStep } from "@/lib/task-calc";

let owner: number;
let sku: number;
let unit: string;
let order: number;

beforeAll(async () => {
  process.env.PII_ENC_KEY ??= randomBytes(32).toString("base64");
  process.env.PII_HASH_KEY ??= randomBytes(32).toString("base64");
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  sku = (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'"))[0].id; // Amazon では FBA だけの機種
  const sato = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'sato@zerobit.example'"))[0].id;
  unit = await startUnit(sato, sku);
  await query(`UPDATE core.units SET status = 'ready', assembled_at = now(), inspected_at = now() WHERE mgmt_no = $1`, [unit]);
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

const raw = (over: Record<string, string> = {}) => ({ orderNo: "＃lx-1001", orderedAt: "2026-12-01T10:00", shipBy: "", skuId: String(sku), qty: "1", totalAmount: "199,800", note: "", ...over });
const input = (over: Record<string, string> = {}) => {
  const p = parseDirectOrderInput(raw(over), new Date("2026-12-31T00:00:00Z"));
  if (!p.ok) throw new Error(p.errors.join());
  return p.value;
};
const task = async () => (await listOpenTasks(["factory_manager"])).find((t) => t.sourceRef === `order:${order}`);

describe("直販の注文", () => {
  it("注文番号の全角・# をそろえる。使えない文字と、割り切れない合計は断る", () => {
    expect(input().orderNo).toBe("LX-1001");
    expect(parseDirectOrderInput(raw({ orderNo: "山田様" }), new Date("2026-12-31T00:00:00Z"))).toMatchObject({ ok: false });
    expect(parseDirectOrderInput(raw({ qty: "3", totalAmount: "100" }), new Date("2026-12-31T00:00:00Z"))).toMatchObject({ ok: false });
  });

  it("登録すると ToDo に出る。確定する前は直せる。Amazon の自社出荷には混ざらない", async () => {
    expect((await listDirectSkus()).map((s) => s.code)).toContain("ZB-G5060-R5");
    const r = await createDirectOrder(owner, input({ orderNo: "LX-1000", qty: "2" }));
    expect(r).toMatchObject({ ok: true });
    order = (r as { id: number }).id;
    expect(await createDirectOrder(owner, input({ orderNo: "LX-1000" }))).toMatchObject({ ok: false, message: "その注文番号は、もう登録されています。" });
    expect(await updateDirectOrder(owner, order, input())).toMatchObject({ ok: true });
    expect(await getDirectOrder(order)).toMatchObject({ orderNo: "LX-1001", qty: 1, totalAmount: 199800, orderedLocal: "2026-12-01T10:00", confirmedAt: null });
    const t = await task();
    expect(t?.title).toBe("直販：LX-1001（ZB-G5060-R5 × 1）を出荷する");
    expect(orderNextStep(t!.order!).text).toBe("内容を確かめて、注文を確定する");
    expect(orderHref(t!.order!)).toBe(`/direct/${order}`);
    expect(await getFbmOrder(order)).toBeNull();
    expect((await listFbmOrders()).map((x) => x.id)).not.toContain(order);
  });

  it("確定する前は結びつけも発送もできない。確定したら内容は直せない", async () => {
    expect(await linkUnit(owner, order, unit)).toMatchObject({ ok: false });
    expect(await markFbmShipped(owner, order)).toMatchObject({ ok: false });
    expect(await confirmDirectOrder(owner, order)).toMatchObject({ ok: true });
    expect(await confirmDirectOrder(owner, order)).toMatchObject({ ok: false });
    expect(await updateDirectOrder(owner, order, input())).toMatchObject({ ok: false });
    const amazon = (await query<{ id: number }>("SELECT id FROM core.orders WHERE channel = 'amazon' AND NOT is_fba LIMIT 1"))[0].id;
    expect(await confirmDirectOrder(owner, amazon)).toMatchObject({ ok: false });
  });

  it("発送すると個体は出荷済みになり、ToDo が終わる。Amazon の出荷通知は記録できない", async () => {
    expect(await linkUnit(owner, order, unit)).toMatchObject({ ok: true });
    expect(await markFbmShipped(owner, order)).toMatchObject({ ok: false });
    await setOrderTracking(owner, order, unit, "1234-5678-9012");
    await updateFbmOrderInfo(owner, order, { carrier: "yamato", note: null });
    expect(await markFbmShipped(owner, order)).toMatchObject({ ok: true });
    expect((await query<{ status: string }>("SELECT status FROM core.units WHERE mgmt_no = $1", [unit]))[0].status).toBe("shipped");
    expect(await task()).toBeUndefined();
    expect(await markShipNotified(owner, order)).toMatchObject({ ok: false });
    expect((await listDirectOrders()).find((x) => x.id === order)?.status).toBe("shipped");
  });

  it("確定する前の注文も取り消せる", async () => {
    const r = (await createDirectOrder(owner, input({ orderNo: "LX-1002" }))) as { id: number };
    expect(await cancelFbmOrder(owner, r.id, "お客様の都合")).toMatchObject({ ok: true });
    expect(await confirmDirectOrder(owner, r.id)).toMatchObject({ ok: false });
    expect(await saveOrderEmail(owner, r.id, "a@example.com")).toMatchObject({ ok: false });
  });
});

describe("注文のメールアドレス", () => {
  it("暗号化して個人情報の区画に置き、直すと鍵を作り直して、使わなくなったアドレスを消す", async () => {
    expect(await saveOrderEmail(owner, order, "まちがい")).toMatchObject({ ok: false });
    expect(await saveOrderEmail(owner, order, "typo@example.com")).toMatchObject({ ok: true });
    const a = (await getOrderContact(order))!;
    expect(a.email).toBe("typo@example.com");
    expect(await saveOrderEmail(owner, order, "TYPO@example.com")).toMatchObject({ ok: true });
    expect((await getOrderContact(order))!.token).toBe(a.token);
    expect(await saveOrderEmail(owner, order, "buyer@example.com")).toMatchObject({ ok: true });
    const b = (await getOrderContact(order))!;
    expect(b.email).toBe("buyer@example.com");
    expect(b.token).not.toBe(a.token);
    expect(await piiQuery("SELECT 1 FROM pii.customer_profiles WHERE customer_id = $1", [a.customerId])).toEqual([]);
    const second = (await createDirectOrder(owner, input({ orderNo: "LX-1003" }))) as { id: number };
    await saveOrderEmail(owner, second.id, "buyer@example.com");
    expect((await getOrderContact(second.id))!.customerId).toBe(b.customerId); // 同じアドレスは同じお客様
  });
});
