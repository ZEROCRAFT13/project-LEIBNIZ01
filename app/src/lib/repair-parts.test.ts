// 修理で交換した部品（テスト用 DB）。在庫と、売ったときの原価の計算を確かめる
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { repairParts, repairSwaps, swapPart, undoSwap } from "@/lib/repair-parts";
import { sendRma } from "@/lib/rma";
import { createRepair, stepRepair } from "@/lib/repairs";

const NO = "ZB-2609-0102";
let staff: { kind: "user"; userId: number };
let unit = 0;
let ticket = 0;
let old: { up: number; model: number; item: number; cost: number; serial: string };
const itemStatus = async (serial: string) => (await query<{ s: string }>(`SELECT status AS s FROM core.part_items WHERE serial_no = $1`, [serial]))[0].s;
const oldStatus = async () => (await query<{ s: string }>(`SELECT status AS s FROM core.part_items WHERE id = $1`, [old.item]))[0].s;
/** 粗利の計算が使う、売ったときの原価 */
const saleCost = async () =>
  (await query<{ c: number }>(`SELECT sum(p.cost_excl_tax + p.alloc_cost)::float8 AS c FROM core.v_unit_sale_parts up JOIN core.part_items p ON p.id = up.part_item_id WHERE up.unit_id = $1`, [unit]))[0].c;
const nowCost = async () =>
  (await query<{ c: number }>(`SELECT sum(p.cost_excl_tax + p.alloc_cost)::float8 AS c FROM core.unit_parts up JOIN core.part_items p ON p.id = up.part_item_id WHERE up.unit_id = $1 AND up.removed_at IS NULL`, [unit]))[0].c;
const swap = (o: object = {}) => swapPart(staff, ticket, { unitPartId: old.up, code: "DUMMY-SWAP-1", reason: "ダミーの故障", disposal: "in_rma", ...o });

beforeAll(async () => {
  staff = { kind: "user", userId: (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id };
  unit = (await query<{ id: number }>("SELECT id FROM core.units WHERE mgmt_no = $1", [NO]))[0].id;
  [old] = await query<typeof old>(
    `SELECT up.id AS up, p.part_model_id AS model, p.id AS item, p.serial_no AS serial, (p.cost_excl_tax + p.alloc_cost)::float8 AS cost FROM core.unit_parts up JOIN core.part_items p ON p.id = up.part_item_id
      WHERE up.unit_id = $1 AND up.removed_at IS NULL AND p.serial_no IS NOT NULL ORDER BY up.id LIMIT 1`,
    [unit],
  );
  await withActor(staff, async (c) => {
    // 元の部品の行を写して、交換用のダミーの部品を2つ用意する
    for (const n of [1, 2]) {
      await c.query(`INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, cost_tax, received_at) VALUES ($1, $2, $3, 0, now())`, [old.model, `DUMMY-SWAP-${n}`, 50_000 * n]);
    }
    await c.query(
      `INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, cost_tax, received_at)
       SELECT id, 'DUMMY-OTHER', 100, 0, now() FROM core.part_models WHERE category <> (SELECT category FROM core.part_models WHERE id = $1) ORDER BY id LIMIT 1`,
      [old.model],
    );
  });
  ticket = (await createRepair(staff, NO, "ダミー")).id!;
});
afterAll(() => getPool().end());

describe("修理で交換した部品", () => {
  it("修理中になるまでは記録できない。種類のちがう部品・足りない入力は断る", async () => {
    expect((await swap()).ok).toBe(false);
    await stepRepair(staff, ticket, "accept", { coverage: "warranty", instructions: "ダミー" });
    await stepRepair(staff, ticket, "arrive", { code: NO });
    await stepRepair(staff, ticket, "start", { coverage: "warranty" });
    for (const bad of [{ code: "DUMMY-OTHER" }, { code: "ない番号" }, { code: "" }, { reason: "" }, { disposal: "in_stock" }, { unitPartId: 0 }]) expect((await swap(bad)).ok).toBe(false);
    expect(await itemStatus("DUMMY-SWAP-1")).toBe("in_stock");
    expect(await oldStatus()).toBe("installed");
  });

  it("交換すると在庫から出て、外した部品はRMA中になる。売ったときの原価は変わらない", async () => {
    const before = await saleCost();
    const count = (await repairParts([ticket])).length;
    expect(await swap()).toMatchObject({ ok: true });
    expect([await itemStatus("DUMMY-SWAP-1"), await oldStatus()]).toEqual(["installed", "in_rma"]);
    expect(await saleCost()).toBe(before);
    expect(await nowCost()).toBe(before - old.cost + 50_000);
    expect(await repairParts([ticket])).toHaveLength(count);
    expect(await repairSwaps([ticket])).toMatchObject([{ cost: 50_000, removedStatus: "in_rma", undoable: true }]);
    expect((await swap({ code: "DUMMY-SWAP-2" })).ok).toBe(false); // もう外した部品
  });

  it("続けて交換して、順に取り消すと、部品も原価も元に戻る", async () => {
    const before = await saleCost();
    const [first] = await repairSwaps([ticket]);
    expect((await swap({ unitPartId: first.installedId, code: "DUMMY-SWAP-2", disposal: "scrapped" })).ok).toBe(true);
    const list = await repairSwaps([ticket]);
    expect(list.map((s) => s.undoable)).toEqual([false, true]);
    expect((await undoSwap(staff, ticket, list[0].installedId)).ok).toBe(false);
    expect(await saleCost()).toBe(before);
    expect((await undoSwap(staff, ticket, list[1].installedId)).ok).toBe(true);
    expect((await undoSwap(staff, ticket, list[1].installedId)).ok).toBe(false);
    expect([await itemStatus("DUMMY-SWAP-1"), await itemStatus("DUMMY-SWAP-2")]).toEqual(["installed", "in_stock"]);
    const [left] = await repairSwaps([ticket]);
    expect((await undoSwap(staff, ticket, left.installedId)).ok).toBe(true);
    expect([await itemStatus("DUMMY-SWAP-1"), await oldStatus()]).toEqual(["in_stock", "installed"]);
    expect(await repairSwaps([ticket])).toEqual([]);
    expect([await saleCost(), await nowCost()]).toEqual([before, before]);
    // 外した部品をもうメーカーに送っていれば、取り消せない
    const [now] = (await repairParts([ticket])).filter((p) => p.serialNo === old.serial);
    expect((await swap({ unitPartId: now.unitPartId })).ok).toBe(true);
    const [s] = await query<{ id: number }>("SELECT id FROM core.suppliers LIMIT 1");
    expect((await sendRma(staff, old.item, { supplierId: s.id, rmaNo: "", reason: "ダミーの故障" })).ok).toBe(true);
    expect((await undoSwap(staff, ticket, (await repairSwaps([ticket]))[0].installedId)).message).toContain("もうメーカー保証に送って");
  });
});
