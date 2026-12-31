// 修理の返送先（テスト用 DB。名前・住所はすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { returnAddresses, saveReturnAddress } from "@/lib/pii/customer-address";
import { parseReturnAddress } from "@/lib/pii/customer-address-calc";
import { eraseCustomer } from "@/lib/pii/customer-erase";
import { findCustomer } from "@/lib/pii/customer-login";
import { endPiiPool, piiQuery } from "@/lib/pii/db";
import { postInquiry } from "@/lib/pii/page-inquiry";
import { customerTokenForTest } from "@/lib/pii/test-login";
import { cancelMyRepair, requestRepair, stepRepair } from "@/lib/repairs";

const input = { name: "ダミー 太郎", postalCode: "０００−００００", address: "ダミー県ダミー市1-2-3\nダミー荘 101", phone: "000-0000-0000" };
let staff: { kind: "user"; userId: number };
let unit = 0;
let me = 0;
let other = 0;
beforeAll(async () => {
  staff = { kind: "user", userId: (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id };
  unit = (await query<{ id: number }>("SELECT id FROM core.units WHERE mgmt_no = 'ZB-2609-0102'"))[0].id;
  me = (await findCustomer(await customerTokenForTest(staff.userId, unit, "dummy.one@example.com")))!.customerId;
  other = (await findCustomer(await customerTokenForTest(staff.userId, unit, "dummy.two@example.com")))!.customerId;
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("修理の返送先", () => {
  it("形をそろえ、足りないものは断る", () => {
    expect(parseReturnAddress(input)).toEqual({ ok: true, value: { name: "ダミー 太郎", postalCode: "000-0000", address: "ダミー県ダミー市1-2-3 ダミー荘 101", phone: "00000000000" } });
    for (const bad of [{ name: " " }, { postalCode: "123" }, { address: "" }, { phone: "12345" }]) expect(parseReturnAddress({ ...input, ...bad }).ok).toBe(false);
    expect(parseReturnAddress(null).ok).toBe(false);
  });

  it("受付を認めるまでは預からない。暗号化して置き、本人の修理の間だけ変えられ、消すと残らない", async () => {
    const cv = (await postInquiry(me, unit, "ダミー")).conversationId!;
    await requestRepair(me, unit, "その他", cv);
    expect((await saveReturnAddress(me, unit, input)).ok).toBe(false);
    const [t] = await query<{ id: number }>(`SELECT id FROM core.repair_tickets WHERE unit_id = $1 AND status = 'received'`, [unit]);
    await stepRepair(staff, t.id, "accept", { coverage: "warranty", instructions: "ダミー" });
    expect((await saveReturnAddress(other, unit, input)).ok).toBe(false);
    expect((await saveReturnAddress(me, unit, input)).ok).toBe(true);
    expect([...(await returnAddresses([me, other]))]).toEqual([[me, { name: "ダミー 太郎", postalCode: "000-0000", address: "ダミー県ダミー市1-2-3 ダミー荘 101", phone: "00000000000" }]]);
    const [row] = await piiQuery<{ a: Buffer }>(`SELECT address_enc AS a FROM pii.customer_profiles WHERE customer_id = $1`, [me]);
    expect(row.a.toString("utf8")).not.toContain("ダミー");
    await cancelMyRepair(me, unit);
    expect((await saveReturnAddress(me, unit, input)).ok).toBe(false);
    await eraseCustomer(staff, me);
    expect((await returnAddresses([me])).size).toBe(0);
  });
});
