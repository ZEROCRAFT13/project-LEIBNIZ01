// 自社用の部品の棚卸（テスト用 DB。部品はダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { listExpenseCategories } from "@/lib/expenses";
import { createInternalAsset, issueInternalPart, listInternalAssets } from "@/lib/internal-parts";
import { checkStocktakePart, closeStocktake, listStocktakes, scanStocktake, startStocktake, stocktakeParts } from "@/lib/internal-stocktake";

const TODAY = "2026-12-10";
let owner: number;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const cat = (await listExpenseCategories()).find((c) => c.name === "消耗品費")!.id;
  await withActor({ kind: "system" }, async (c) => {
    const ssd = (
      await c.query<{ id: number }>(
        `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('ssd', 'TEST', 'ST-SSD', '棚卸テストSSD', true) RETURNING id`,
      )
    ).rows[0].id;
    const fan = (
      await c.query<{ id: number }>(
        `INSERT INTO core.part_models (category, maker, model_no, name, jan_code, serial_required) VALUES ('fan', 'TEST', 'ST-FAN', '棚卸テストファン', '4900000000994', false) RETURNING id`,
      )
    ).rows[0].id;
    const cable = (
      await c.query<{ id: number }>(
        `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('other', 'TEST', 'ST-CABLE', '棚卸テストケーブル', false) RETURNING id`,
      )
    ).rows[0].id;
    for (const s of ["ST-SSD-1", "ST-SSD-2"]) await c.query(`INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax) VALUES ($1, $2, 9000)`, [ssd, s]);
    for (let k = 0; k < 2; k++) await c.query(`INSERT INTO core.part_items (part_model_id, cost_excl_tax) VALUES ($1, 800)`, [fan]);
    await c.query(`INSERT INTO core.part_items (part_model_id, cost_excl_tax) VALUES ($1, 300)`, [cable]);
  });
  await createInternalAsset(owner, { name: "棚卸テスト機", purpose: "テスト", location: "棚A" });
  const asset = (await listInternalAssets()).find((a) => a.name === "棚卸テスト機")!.id;
  const issue = (code: string, dest: Record<string, string>) =>
    issueInternalPart(owner, { code, purpose: "棚卸テスト", categoryId: String(cat), issuedOn: TODAY, assetId: "spare", location: "", ...dest }, TODAY);
  expect(await issue("ST-SSD-1", { assetId: String(asset) })).toMatchObject({ ok: true });
  expect(await issue("ST-SSD-2", { location: "棚B" })).toMatchObject({ ok: true });
  expect(await issue("4900000000994", { location: "棚B" })).toMatchObject({ ok: true });
  expect(await issue("4900000000994", { location: "棚B" })).toMatchObject({ ok: true });
  // バーコードのない部品は、在庫の一覧から型番で払い出したことにする
  await withActor({ kind: "user", userId: owner }, (c) =>
    c.query(
      `INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, location, created_by)
       SELECT i.id, $1, 300, '棚卸テスト', $2, '棚B', $3 FROM core.part_items i JOIN core.part_models m ON m.id = i.part_model_id WHERE m.model_no = 'ST-CABLE'`,
      [TODAY, cat, owner],
    ),
  );
});
afterAll(async () => {
  await getPool().end();
});

const mine = async (id: number) => (await stocktakeParts(id)).filter((p) => p.name.startsWith("棚卸テスト"));

describe("自社用の部品の棚卸", () => {
  let st: number;

  it("始めると、同時に2つは始められない。始める前は読めない", async () => {
    expect(await scanStocktake(owner, "ST-SSD-1")).toMatchObject({ ok: false, message: "棚卸を始めていません。" });
    expect(await startStocktake(owner)).toMatchObject({ ok: true });
    expect(await startStocktake(owner)).toMatchObject({ ok: false });
    st = (await listStocktakes())[0].id;
  });

  it("シリアルで読むとその部品、JAN で読むとまだ読んでいない1個。2回読んでも1個。知らない番号・販売用の在庫は読めない", async () => {
    expect(await scanStocktake(owner, "st-ssd-1")).toMatchObject({ ok: true, message: expect.stringContaining("ありました") });
    expect(await scanStocktake(owner, "ST-SSD-1")).toMatchObject({ ok: true, message: expect.stringContaining("もう読んでいます") });
    expect(await scanStocktake(owner, "4900000000994")).toMatchObject({ ok: true });
    expect(await scanStocktake(owner, "4900000000994")).toMatchObject({ ok: true });
    expect(await scanStocktake(owner, "4900000000994")).toMatchObject({ ok: false, message: expect.stringContaining("もう全部読みました") });
    expect(await scanStocktake(owner, "NOT-A-PART")).toMatchObject({ ok: false });
    const parts = await mine(st);
    expect(parts.filter((p) => !p.scanned).map((p) => [p.name, p.hasBarcode])).toEqual([
      ["棚卸テストSSD", true],
      ["棚卸テストケーブル", false],
    ]);
  });

  it("バーコードのない部品は「あった」を押す。締めると、数を残し、もう読めない", async () => {
    const cable = (await mine(st)).find((p) => p.name === "棚卸テストケーブル")!;
    expect(await checkStocktakePart(owner, cable.id)).toMatchObject({ ok: true });
    const r = await closeStocktake(owner);
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("見つかりません") });
    const [last] = await listStocktakes();
    expect(last.closedAt).not.toBeNull();
    expect(last.expected! - last.found!).toBe(last.missing);
    expect(last.missing).toBeGreaterThanOrEqual(1); // ST-SSD-2 は読んでいない
    expect((await mine(st)).filter((p) => !p.scanned).map((p) => p.serialNo)).toEqual(["ST-SSD-2"]);
    expect(await scanStocktake(owner, "ST-SSD-2")).toMatchObject({ ok: false, message: "棚卸を始めていません。" });
    await expect(
      withActor({ kind: "user", userId: owner }, (c) =>
        c.query(`INSERT INTO core.internal_stocktake_scans (stocktake_id, internal_part_id, how, scanned_by) VALUES ($1, $2, 'manual', $3)`, [st, cable.id, owner]),
      ),
    ).rejects.toThrow("締めた棚卸には足せません");
  });
});
