// メーカー保証（RMA）の申請と結果（テスト用 DB）。在庫の数と評価額が合うことを確かめる
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { listRmaClosed, listRmaOpen, resolveRma, sendRma } from "@/lib/rma";

let staff: { kind: "user"; userId: number };
let supplier = 0;
const items: number[] = [];
const item = async (serial: string) => (await query<{ status: string; cost: number }>(`SELECT status, (cost_excl_tax + alloc_cost)::float8 AS cost FROM core.part_items WHERE serial_no = $1`, [serial]))[0];
/** 在庫とRMA中の原価の合計（在庫の評価に入る分） */
const value = async () => (await query<{ v: number }>(`SELECT sum(cost_excl_tax + alloc_cost)::float8 AS v FROM core.part_items WHERE status IN ('in_stock', 'in_rma')`))[0].v;
const caseOf = async (id: number) => (await listRmaOpen()).find((r) => r.itemId === id)!.caseId!;

beforeAll(async () => {
  staff = { kind: "user", userId: (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id };
  supplier = (await query<{ id: number }>("SELECT id FROM core.suppliers ORDER BY id LIMIT 1"))[0].id;
  await withActor(staff, async (c) => {
    for (const n of [1, 2, 3, 4]) {
      const r = await c.query<{ id: number }>(
        `INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, status) SELECT id, $1, $2, 'in_rma' FROM core.part_models WHERE serial_required ORDER BY id LIMIT 1 RETURNING id`,
        [`DUMMY-RMA-${n}`, 10_000 * n],
      );
      items.push(r.rows[0].id);
    }
  });
});
afterAll(() => getPool().end());

const send = (id: number, o = {}) => sendRma(staff, id, { supplierId: supplier, rmaNo: "R-1", reason: "ダミーの故障", ...o });

describe("メーカー保証（RMA）", () => {
  it("送ったことを記録し、受付番号をあとから直せる", async () => {
    expect((await send(items[0], { reason: "" })).ok).toBe(false);
    expect((await send(items[0], { supplierId: 0 })).ok).toBe(false);
    for (const id of items) expect((await send(id)).ok).toBe(true);
    expect((await send(items[0], { rmaNo: "R-2" })).message).toContain("直しました");
    expect((await listRmaOpen()).find((r) => r.itemId === items[0])).toMatchObject({ status: "sent", rmaNo: "R-2", cost: 10_000 });
  });

  it("交換品は原価を引き継いで在庫に入り、評価額は変わらない。2回は記録できない", async () => {
    const before = await value();
    const id = await caseOf(items[0]);
    expect((await resolveRma(staff, id, "replaced", { serial: "" })).ok).toBe(false);
    expect((await resolveRma(staff, id, "replaced", { serial: "DUMMY-RMA-2" })).ok).toBe(false); // もうある
    expect((await resolveRma(staff, id, "でたらめ", {})).ok).toBe(false);
    expect((await resolveRma(staff, id, "replaced", { serial: "dummy-new-1" })).ok).toBe(true);
    expect([await item("DUMMY-NEW-1"), await item("DUMMY-RMA-1")]).toEqual([{ status: "in_stock", cost: 10_000 }, { status: "scrapped", cost: 10_000 }]);
    expect(await value()).toBe(before);
    expect((await resolveRma(staff, id, "replaced", { serial: "DUMMY-NEW-2" })).ok).toBe(false);
  });

  it("同じシリアルで戻れば元の部品を在庫に戻し、返金と断られた分は評価額から外す", async () => {
    const before = await value();
    expect((await resolveRma(staff, await caseOf(items[1]), "replaced", { serial: "DUMMY-RMA-2" })).ok).toBe(true);
    expect((await item("DUMMY-RMA-2")).status).toBe("in_stock");
    expect(await value()).toBe(before);
    expect((await resolveRma(staff, await caseOf(items[2]), "refunded", { amount: "" })).ok).toBe(false);
    expect((await resolveRma(staff, await caseOf(items[2]), "refunded", { amount: "30,000" })).ok).toBe(true);
    expect((await resolveRma(staff, await caseOf(items[3]), "rejected", {})).ok).toBe(false);
    expect((await resolveRma(staff, await caseOf(items[3]), "rejected", { note: "落下の跡" })).ok).toBe(true);
    expect(await value()).toBe(before - 70_000);
    expect((await listRmaClosed()).slice(0, 4).map((r) => r.status).sort()).toEqual(["refunded", "rejected", "replaced", "replaced"]);
  });
});
