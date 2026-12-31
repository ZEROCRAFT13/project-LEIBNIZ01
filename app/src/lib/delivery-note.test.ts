// PC に同梱する納品書（仕様書 F13）。金額の合計、刷れる条件、FBA 用に注文と金額が入らないこと
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUnit } from "@/lib/assembly";
import { getPool, query } from "@/lib/db";
import { getFbaDeliveryNote } from "@/lib/delivery-note";
import { fbmDeliveryNote } from "@/lib/delivery-note-calc";
import { createFbmOrder, getFbmOrder, linkUnit } from "@/lib/fbm";

const NOW = new Date("2027-01-05T03:00:00Z");
const base = {
  orderNo: "503-1234567-0000001",
  status: "open",
  orderedAt: new Date("2027-01-04T03:00:00Z"),
  shippedAt: null as Date | null,
  qty: 3,
  linked: 3,
  totalAmount: 899_400,
  lines: [
    { skuCode: "A", skuName: "機種A", qty: 2, unitPrice: 349_800 },
    { skuCode: "B", skuName: "機種B", qty: 1, unitPrice: 199_800 },
  ],
  units: [
    { mgmtNo: "ZB-2701-0002", skuCode: "B" },
    { mgmtNo: "ZB-2701-0001", skuCode: "A" },
    { mgmtNo: "ZB-2701-0003", skuCode: "A" },
  ],
};

describe("自社出荷用", () => {
  it("明細の金額は単価×数量、合計は注文の合計。個体は機種ごとに分かれる", () => {
    const r = fbmDeliveryNote(base, NOW);
    expect(r).toEqual({
      ok: true,
      note: {
        orderNo: base.orderNo,
        orderedAt: base.orderedAt,
        issuedAt: NOW,
        total: 899_400,
        lines: [
          { name: "機種A", qty: 2, unitPrice: 349_800, amount: 699_600, mgmtNos: ["ZB-2701-0001", "ZB-2701-0003"] },
          { name: "機種B", qty: 1, unitPrice: 199_800, amount: 199_800, mgmtNos: ["ZB-2701-0002"] },
        ],
      },
    });
  });

  it("同じ機種の明細が2つでも、個体は1回ずつ載る", () => {
    const line = { skuCode: "A", skuName: "機種A", qty: 1, unitPrice: 100 };
    const r = fbmDeliveryNote({ ...base, qty: 2, linked: 2, totalAmount: 200, lines: [line, line], units: base.units.slice(1) }, NOW);
    expect(r.ok && r.note.lines.map((l) => l.mgmtNos)).toEqual([["ZB-2701-0001"], ["ZB-2701-0003"]]);
  });

  it("発送したあとに刷り直すと、発行日は発送した日", () => {
    const shippedAt = new Date("2027-01-04T09:00:00Z");
    const r = fbmDeliveryNote({ ...base, status: "shipped", shippedAt }, NOW);
    expect(r.ok && r.note.issuedAt).toEqual(shippedAt);
  });

  it("取り消した注文・個体がそろわない注文・合計が合わない注文は刷れない", () => {
    expect(fbmDeliveryNote({ ...base, status: "cancelled" }, NOW).ok).toBe(false);
    expect(fbmDeliveryNote({ ...base, linked: 2 }, NOW)).toMatchObject({ ok: false, message: expect.stringContaining("2 / 3台") });
    expect(fbmDeliveryNote({ ...base, totalAmount: 899_399 }, NOW)).toMatchObject({ ok: false, message: expect.stringContaining("合いません") });
  });
});

describe("DB のデータから", () => {
  let owner: number;
  let sato: number;
  const id = async (sql: string) => (await query<{ id: number }>(sql))[0].id;
  const unit = async (skuCode: string, passed = true) => {
    const no = await startUnit(sato, await id(`SELECT id FROM core.skus WHERE code = '${skuCode}'`));
    await query(`UPDATE core.units SET status = 'inspecting', assembled_at = now() - interval '1 hour' WHERE mgmt_no = $1`, [no]);
    await query(
      `INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by) SELECT id, 'assembled', 'wiring', 'local:' || mgmt_no || '.jpg', repeat('e', 64), 'image/jpeg', 1, $2 FROM core.units WHERE mgmt_no = $1`,
      [no, owner],
    );
    for (const stage of passed ? ["assembled", "software"] : ["assembled"]) {
      await query(`INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c, max_gpu_temp_c) SELECT id, $2, $3, 'pass', 60, 80, 70 FROM core.units WHERE mgmt_no = $1`, [no, owner, stage]);
    }
    await query(`UPDATE core.units SET status = 'ready', inspected_at = now() WHERE mgmt_no = $1`, [no]);
    return no;
  };
  beforeAll(async () => {
    owner = await id("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
    sato = await id("SELECT id FROM core.users WHERE email = 'sato@zerobit.example'");
  });
  afterAll(() => getPool().end());

  it("FBA 用は、②に合格した個体だけ。載せるのは管理番号と機種名だけ。組立に戻したら刷れない", async () => {
    expect(await getFbaDeliveryNote(await unit("ZB-G5070-R7", false))).toBeNull();
    const no = await unit("ZB-G5070-R7");
    const [{ name }] = await query<{ name: string }>("SELECT name FROM core.skus WHERE code = 'ZB-G5070-R7'");
    expect(await getFbaDeliveryNote(no.toLowerCase())).toEqual({ mgmtNo: no, name });
    await query("UPDATE core.units SET status = 'assembling' WHERE mgmt_no = $1", [no]);
    expect(await getFbaDeliveryNote(no)).toBeNull();
  });

  it("自社出荷だけの機種は、FBA 用を刷れない", async () => {
    const no = await unit("ZB-G5070-R7");
    await query("UPDATE core.skus SET amazon_fulfillment = 'fbm' WHERE code = 'ZB-G5070-R7'");
    expect(await getFbaDeliveryNote(no)).toBeNull();
    await query("UPDATE core.skus SET amazon_fulfillment = 'both' WHERE code = 'ZB-G5070-R7'");
  });

  it("自社出荷の注文に結びつけると、金額入りだけが刷れる", async () => {
    const no = await unit("ZB-G5070-R7");
    const skuId = await id("SELECT id FROM core.skus WHERE code = 'ZB-G5070-R7'");
    const made = await createFbmOrder(owner, { orderNo: "503-7654321-0000009", orderedAt: new Date(), shipBy: "2027-01-06", skuId, qty: 1, totalAmount: 349_800, note: null });
    if (!("id" in made) || !made.id) throw new Error(made.message);
    expect(fbmDeliveryNote((await getFbmOrder(made.id))!, NOW).ok).toBe(false);
    expect(await linkUnit(owner, made.id, no)).toMatchObject({ ok: true });
    expect(fbmDeliveryNote((await getFbmOrder(made.id))!, NOW)).toMatchObject({ ok: true, note: { total: 349_800, lines: [{ mgmtNos: [no], amount: 349_800 }] } });
    expect(await getFbaDeliveryNote(no)).toBeNull();
  });
});
