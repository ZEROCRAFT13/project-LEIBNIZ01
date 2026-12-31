// 進み具合のページ（ダミーデータの DB に対して）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { allocateUnit } from "@/lib/allocations";
import { startUnit } from "@/lib/assembly";
import { getPool, query } from "@/lib/db";
import { confirmDirectOrder, createDirectOrder } from "@/lib/direct";
import { cancelFbmOrder, linkUnit, markFbmShipped, setOrderTracking, updateFbmOrderInfo } from "@/lib/fbm";
import { orderPageUrl } from "@/lib/order-page-calc";
import { endPiiPool } from "@/lib/pii/db";
import { getOrderContact, saveOrderEmail } from "@/lib/pii/order-contact";
import { findOrder, orderView } from "@/lib/pii/order-page";

let owner: number;
let sku: number;
const make = async (no: string) =>
  ((await createDirectOrder(owner, { orderNo: no, orderedAt: new Date(), shipBy: null, skuId: sku, qty: 1, totalAmount: 199800, note: "社内だけのメモ" })) as { id: number }).id;

beforeAll(async () => {
  process.env.PII_ENC_KEY ??= randomBytes(32).toString("base64");
  process.env.PII_HASH_KEY ??= randomBytes(32).toString("base64");
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  sku = (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'"))[0].id;
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("進み具合のページ", () => {
  it("鍵が合い、確定した注文だけ開ける。注文番号では開けない", async () => {
    const id = await make("PG-1");
    await saveOrderEmail(owner, id, "page@example.com");
    const { token, customerId } = (await getOrderContact(id))!;
    expect(orderPageUrl("https://example.com/", token)).toBe(`https://example.com/r/order#k=${token}`);
    expect(await findOrder(token)).toBeNull(); // 確定する前
    await confirmDirectOrder(owner, id);
    expect(await findOrder(token)).toEqual({ orderId: id, customerId });
    for (const bad of ["PG-1", "", null, `${token.slice(0, 42)}${token.endsWith("A") ? "B" : "A"}`, token + "A"]) expect(await findOrder(bad)).toBeNull();
    // アドレスを直すと、前のリンクは使えない
    await saveOrderEmail(owner, id, "fixed@example.com");
    expect(await findOrder(token)).toBeNull();
  });

  it("管理番号・製品シリアル・金額・メモ・アドレスは返さない。追跡番号は発送してから", async () => {
    const id = await make("PG-2");
    await saveOrderEmail(owner, id, "page2@example.com");
    await confirmDirectOrder(owner, id);
    const sato = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'sato@zerobit.example'"))[0].id;
    const unit = await startUnit(sato, sku);
    await query(`UPDATE core.units SET status = 'ready', assembled_at = now(), inspected_at = now() WHERE mgmt_no = $1`, [unit]);
    await allocateUnit(owner, id, unit);
    await linkUnit(owner, id, unit);
    await setOrderTracking(owner, id, unit, "1234-5678-9012");
    await updateFbmOrderInfo(owner, id, { carrier: "yamato", note: "社内だけのメモ" });
    expect(await orderView(id)).toMatchObject({ orderNo: "PG-2", carrier: null, shippedAt: null, units: [{ stage: "finishing", trackingNo: null }] });
    await markFbmShipped(owner, id);
    const v = (await orderView(id))!;
    expect(v).toMatchObject({ carrier: "yamato", units: [{ stage: "shipped", trackingNo: "1234-5678-9012" }], closed: null });
    const [u] = await query<{ s: string }>("SELECT product_serial AS s FROM core.units WHERE mgmt_no = $1", [unit]);
    for (const secret of [unit, u.s, "199800", "社内だけのメモ", "example.com"]) expect(JSON.stringify(v)).not.toContain(secret);
  });

  it("取り消した注文は、取り消したことが分かる", async () => {
    const id = await make("PG-3");
    await confirmDirectOrder(owner, id);
    await cancelFbmOrder(owner, id, "テスト");
    expect(await orderView(id)).toMatchObject({ closed: "cancelled" });
  });
});
