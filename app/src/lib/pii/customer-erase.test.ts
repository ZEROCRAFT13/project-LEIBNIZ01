// 保管期間の過ぎた個人情報を消す（テスト用 DB。お客様はすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { confirmDirectOrder, createDirectOrder } from "@/lib/direct";
import { cancelFbmOrder } from "@/lib/fbm";
import { eraseCustomer, eraseCustomerOf, eraseExpiredCustomers, expiredCustomers } from "@/lib/pii/customer-erase";
import { findCustomer } from "@/lib/pii/customer-login";
import { endPiiPool, piiQuery } from "@/lib/pii/db";
import { getConversation, listInbox, setConversationStatus } from "@/lib/pii/inbox";
import { getOrderContact, saveOrderEmail } from "@/lib/pii/order-contact";
import { findOrder } from "@/lib/pii/order-page";
import { postInquiry } from "@/lib/pii/page-inquiry";
import { customerTokenForTest } from "@/lib/pii/test-login";

let owner = 0;
let unit = 0;
let end = "";
const day = (ymd: string, months: number, days = 0) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const person = async (email: string) => {
  const token = await customerTokenForTest(owner, unit, email);
  return { token, id: (await findCustomer(token))!.customerId };
};
const count = async (table: string, id: number) => (await piiQuery<{ n: number }>(`SELECT count(*)::int AS n FROM pii.${table} WHERE customer_id = $1`, [id]))[0].n;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const [u] = await query<{ id: number; warranty_end: string }>(
    "SELECT u.id, w.warranty_end FROM core.units u JOIN core.v_unit_warranty w ON w.unit_id = u.id WHERE u.mgmt_no = 'ZB-2609-0118'",
  );
  unit = u.id;
  end = u.warranty_end;
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("個人情報の保管期間", () => {
  it("登録した人は、保証の終わりから12か月まで残し、次の日に消す。登録と保証は残る", async () => {
    const p = await person("dummy.registered@example.com");
    await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.product_registrations SET customer_id = $1 WHERE unit_id = $2`, [p.id, unit]));
    const last = day(end, 12);
    expect(await expiredCustomers(last)).not.toContain(p.id);
    const r = await postInquiry(p.id, unit, "ダミーの相談");
    expect(await expiredCustomers(day(last, 0, 1))).not.toContain(p.id); // 返信待ちのあいだは消さない
    await setConversationStatus({ kind: "user", userId: owner }, r.conversationId!, "closed");
    expect(await expiredCustomers(day(last, 0, 1))).toContain(p.id);

    expect(await eraseExpiredCustomers(day(last, 0, 1))).toBeGreaterThanOrEqual(1);
    for (const t of ["customer_profiles", "customer_sessions"]) expect(await count(t, p.id)).toBe(0);
    expect(await findCustomer(p.token)).toBeNull();
    expect(await getConversation(r.conversationId!)).toMatchObject({ status: "closed", counterpart: null, subject: "", messages: [{ text: "（個人情報の保管期間が過ぎたか、お客様の求めで消しました）" }] });
    expect((await listInbox({ channel: "page", mailbox: null, spam: false }))[0]).toMatchObject({ preview: "" });
    const [w] = await query<{ registered: boolean; warranty_end: string }>(`SELECT registered, warranty_end FROM core.v_unit_warranty WHERE unit_id = $1`, [unit]);
    expect(w).toEqual({ registered: true, warranty_end: end });
    expect(await eraseCustomer({ kind: "system" }, p.id)).toBe(false); // もう消してある
  });

  it("登録していない人は、最後の利用から12か月。設定がおかしければ、だれも消さない", async () => {
    const p = await person("dummy.visitor@example.com");
    const today = (await query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Tokyo')::date::text AS d`))[0].d;
    expect(await expiredCustomers(day(today, 11))).not.toContain(p.id);
    expect(await expiredCustomers(day(today, 13))).toContain(p.id);
    for (const bad of ["0", "null", '"あ"']) {
      await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'customer_retention_months'`, [bad]));
      expect(await expiredCustomers(day(today, 600))).toEqual([]);
    }
    await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.settings SET value = '12' WHERE key = 'customer_retention_months'`));
    // 頼まれて消す。同じアドレスでまた来たら、新しいお客様として始まる
    const r = await postInquiry(p.id, unit, "消してください。");
    expect(await eraseCustomerOf({ kind: "user", userId: owner }, r.conversationId!)).toMatchObject({ ok: true });
    expect(await eraseCustomerOf({ kind: "user", userId: owner }, r.conversationId!)).toMatchObject({ ok: false });
    const [mail] = await query<{ id: number }>("SELECT id FROM core.conversations WHERE channel <> 'page' LIMIT 1");
    if (mail) expect(await eraseCustomerOf({ kind: "user", userId: owner }, mail.id)).toMatchObject({ ok: false });
    expect((await person("dummy.visitor@example.com")).id).not.toBe(p.id);
  });

  it("直販で注文しただけの人も、発送から12か月で消す。進んでいる注文があるあいだは残す", async () => {
    const [sku] = await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'");
    const made = (await createDirectOrder(owner, { orderNo: "ER-1", orderedAt: new Date(), shipBy: null, skuId: sku.id, qty: 1, totalAmount: 1000, note: null })) as { id: number };
    await saveOrderEmail(owner, made.id, "dummy.buyer@example.com");
    await confirmDirectOrder(owner, made.id);
    const { customerId, token } = (await getOrderContact(made.id))!;
    const today = (await query<{ d: string }>(`SELECT (now() AT TIME ZONE 'Asia/Tokyo')::date::text AS d`))[0].d;
    expect(await findOrder(token)).not.toBeNull();
    expect(await expiredCustomers(day(today, 13))).not.toContain(customerId); // まだ進んでいる
    const r = await postInquiry(customerId, { orderId: made.id }, "ダミーの相談");
    await setConversationStatus({ kind: "user", userId: owner }, r.conversationId!, "closed");
    expect(await eraseCustomerOf({ kind: "user", userId: owner }, r.conversationId!)).toMatchObject({ ok: false, message: expect.stringContaining("直販の注文が進んでいます") });
    await cancelFbmOrder(owner, made.id, "テスト");
    expect(await expiredCustomers(day(today, 11))).not.toContain(customerId);
    expect(await expiredCustomers(day(today, 13))).toContain(customerId);
    expect(await eraseCustomer({ kind: "system" }, customerId)).toBe(true);
    expect(await findOrder(token)).toBeNull();
    for (const t of ["order_contacts", "customer_profiles"]) expect(await count(t, customerId)).toBe(0);
  });

  it("保証の終わりが分からない登録のある人は、消さない", async () => {
    const p = await person("dummy.unknown@example.com");
    const [u] = await query<{ id: number }>(
      "SELECT u.id FROM core.units u JOIN core.v_unit_warranty w ON w.unit_id = u.id WHERE w.warranty_end IS NULL AND NOT w.registered ORDER BY u.id LIMIT 1",
    );
    await withActor({ kind: "system" }, (c) => c.query(`INSERT INTO core.product_registrations (unit_id, customer_id, verification) VALUES ($1, $2, 'pending')`, [u.id, p.id]));
    expect(await expiredCustomers("2099-01-01")).not.toContain(p.id);
  });
});
