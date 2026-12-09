// 自社用の部品の払い出しと自社の機器（テスト用 DB。部品はダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { expenseItems, listExpenseCategories, listMonthExpenses } from "@/lib/expenses";
import {
  createInternalAsset,
  disposeInternalPart,
  issueInternalPart,
  listInternalAssets,
  listInternalParts,
  moveInternalPart,
  retireInternalAsset,
  returnInternalPart,
  setInternalPartCondition,
} from "@/lib/internal-parts";
import { businessMonth } from "@/lib/sales-summary-calc";

const TODAY = "2026-12-10";
let owner: number;
let shomohin: number;
let server: number;

const itemStatus = async (serial: string) =>
  (await query<{ status: string; asset_class: string }>(`SELECT status, asset_class FROM core.part_items WHERE serial_no = $1`, [serial]))[0];
const issue = (code: string, dest: { assetId?: string; location?: string }, purpose = "ローカルLLM用") =>
  issueInternalPart(
    owner,
    { code, purpose, assetId: dest.assetId ?? "spare", location: dest.location ?? "", categoryId: String(shomohin), issuedOn: "2026-11-20" },
    TODAY,
  );

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  shomohin = (await listExpenseCategories()).find((c) => c.name === "消耗品費")!.id;
  await withActor({ kind: "system" }, async (c) => {
    const model = (
      await c.query<{ id: number }>(
        `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('gpu', 'TEST', 'INTERNAL-GPU', '自社用テストGPU', true) RETURNING id`,
      )
    ).rows[0].id;
    for (const s of ["INT-GPU-1", "INT-GPU-2", "INT-GPU-3"]) {
      await c.query(`INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax) VALUES ($1, $2, 80000)`, [model, s]);
    }
    await c.query(`UPDATE core.part_items SET alloc_cost = 500 WHERE serial_no = 'INT-GPU-1'`);
  });
});
afterAll(async () => {
  await getPool().end();
});

describe("自社用の部品の払い出し", () => {
  it("機器を登録する。名前・用途・置き場所は必ず入れる。同じ名前は作れない", async () => {
    expect(await createInternalAsset(owner, { name: "GPUサーバー1号機", purpose: "ローカルLLM", location: "事務所の棚A" })).toMatchObject({ ok: true });
    expect(await createInternalAsset(owner, { name: "GPUサーバー1号機", purpose: "x", location: "x" })).toMatchObject({ ok: false });
    expect(await createInternalAsset(owner, { name: "検証機", purpose: "", location: "棚" })).toMatchObject({ ok: false });
    server = (await listInternalAssets()).find((a) => a.name === "GPUサーバー1号機")!.id;
  });

  it("機器に付けるか、置き場所つきの予備にして払い出す。用途は必ず入れる。在庫から外れ、原価を固める", async () => {
    expect(await issue("int-gpu-1", { assetId: String(server) })).toMatchObject({ ok: true, message: expect.stringContaining("80,500円") });
    expect(await itemStatus("INT-GPU-1")).toEqual({ status: "transferred", asset_class: "internal_use" });
    expect(await issue("INT-GPU-2", { location: "" })).toMatchObject({ ok: false, message: expect.stringContaining("置き場所") });
    expect(await issue("INT-GPU-2", { location: "棚B-3" }, " ")).toMatchObject({ ok: false, message: expect.stringContaining("用途") });
    expect(await issue("INT-GPU-2", { location: "棚B-3" }, "予備のGPU")).toMatchObject({ ok: true });
    expect(await issue("INT-GPU-2", { location: "棚B-3" })).toMatchObject({ ok: false, message: expect.stringContaining("在庫にありません") });
    expect((await listInternalAssets()).find((a) => a.id === server)).toMatchObject({ parts: 1, cost: 80500 });
    expect((await listInternalParts("spare")).map((p) => [p.serialNo, p.location])).toEqual([["INT-GPU-2", "棚B-3"]]);
  });

  it("払い出した月の経費（区分は選んだもの）に、税抜の原価のまま入る", async () => {
    const items = (await expenseItems(["2026-11"])).filter((i) => i.category === "消耗品費");
    const b = businessMonth({ month: "2026-11", contribution: 0 }, items);
    const row = b.expenses.find((e) => e.category === "消耗品費")!;
    expect(row.amount).toBeGreaterThanOrEqual(160500);
    expect(row.amount).toBe(row.paid); // 税抜の原価なので 10/11 しない
    expect((await listMonthExpenses("2026-11")).filter((e) => e.kind === "internal").map((e) => e.amount).sort()).toEqual([80000, 80500]);
  });

  it("付け替え・故障・廃棄。部品が付いている機器は引退にできない", async () => {
    const [onServer] = await listInternalParts(server);
    expect(await retireInternalAsset(owner, server)).toMatchObject({ ok: false });
    expect(await setInternalPartCondition(owner, onServer.id, "broken")).toMatchObject({ ok: true });
    expect(await moveInternalPart(owner, onServer.id, { assetId: "spare", location: "故障品の箱" })).toMatchObject({ ok: true });
    expect(await retireInternalAsset(owner, server)).toMatchObject({ ok: true });
    expect(await moveInternalPart(owner, onServer.id, { assetId: String(server), location: "" })).toMatchObject({ ok: false });
    expect(await disposeInternalPart(owner, onServer.id, { kind: "scrapped", reason: "", disposedOn: TODAY }, TODAY)).toMatchObject({ ok: false });
    expect(await disposeInternalPart(owner, onServer.id, { kind: "scrapped", reason: "ファンが回らない", disposedOn: TODAY }, TODAY)).toMatchObject({ ok: true });
    expect((await itemStatus("INT-GPU-1")).status).toBe("scrapped");
    expect(await setInternalPartCondition(owner, onServer.id, "ok")).toMatchObject({ ok: false });
  });

  it("まちがえて払い出した部品は在庫に戻せる。戻すと経費から外れ、また払い出せる", async () => {
    const [spare] = await listInternalParts("spare");
    expect(spare.serialNo).toBe("INT-GPU-2");
    expect(await returnInternalPart(owner, spare.id)).toMatchObject({ ok: true });
    expect(await itemStatus("INT-GPU-2")).toEqual({ status: "in_stock", asset_class: "parts_inventory" });
    expect((await listMonthExpenses("2026-11")).filter((e) => e.kind === "internal").map((e) => e.amount)).toEqual([80500]);
    expect(await issue("INT-GPU-2", { location: "棚B-4" })).toMatchObject({ ok: true });
  });
});
