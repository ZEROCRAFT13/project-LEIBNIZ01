// 在庫の評価と月の締め（テスト用 DB。ダミーの仕入れ・部品）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { autoClosePreviousMonth, closeMonth, getValuation, listCloses } from "@/lib/inventory";
import { parsePurchaseInput } from "@/lib/purchase-calc";
import { createPurchase, getPurchase, listSuppliers, receiveBulk } from "@/lib/purchasing";

let owner: number;
let model: number;
let before: Awaited<ReturnType<typeof getValuation>>;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  model = (await query<{ id: number }>(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('case', 'TEST', 'INV-CASE', '評価テストケース', false) RETURNING id`,
  ))[0].id;
  before = await getValuation();
});
afterAll(async () => {
  await getPool().end();
});

describe("在庫の評価", () => {
  it("発注すると未着品、入荷すると部品になる。原価は税抜の本体＋送料の振り分け", async () => {
    const shop = (await listSuppliers()).find((s) => s.name === "ドスパラ")!.id;
    const parsed = parsePurchaseInput(
      {
        supplierId: String(shop),
        orderNo: "INV-1",
        orderedOn: "2026-11-10",
        paymentMethod: "card",
        tax: "",
        lines: [
          { partModelId: String(model), description: "", qty: "4", unitPrice: "11000" }, // 税抜 10,000
          { partModelId: null, description: "送料", qty: "1", unitPrice: "880" }, // 税抜 800 → 1個 200
        ],
      },
      "2026-12-08",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join());
    const id = await createPurchase(owner, parsed.value);
    const ordered = await getValuation();
    expect(ordered.categories.in_transit.actual - before.categories.in_transit.actual).toBe(40_800);

    const line = (await getPurchase(id))!.lines[0];
    expect(await receiveBulk(owner, line.id, 3, "")).toMatchObject({ ok: true });
    const v = await getValuation();
    expect(v.categories.parts.actual - before.categories.parts.actual).toBe(30_600);
    expect(v.categories.in_transit.actual - before.categories.in_transit.actual).toBe(10_200);
    // 最終仕入原価法：直近の仕入れの1個 10,200 × 3
    expect(v.categories.parts.lastCost - before.categories.parts.lastCost).toBe(30_600);
    expect(v.byModel.find((m) => m.partModelId === model)).toMatchObject({ count: 3, actual: 30_600, lastUnit: 10_200 });
  });

  it("終わった月だけ、1回だけ締められる。締めた数字は残る", async () => {
    expect(await closeMonth({ kind: "user", userId: owner }, "2026-12-01", "2026-12-08")).toMatchObject({ ok: false });
    expect(await closeMonth({ kind: "user", userId: owner }, "2026-10-01", "2026-12-08")).toMatchObject({ ok: true });
    expect(await closeMonth({ kind: "user", userId: owner }, "2026-10-01", "2026-12-08")).toMatchObject({ ok: false });
    const [c] = (await listCloses()).filter((x) => x.month === "2026-10-01");
    expect(c.values.total.actual).toBe((await getValuation()).total.actual);
  });

  it("月の初め（1〜3日）だけ、前の月を自動で締める", async () => {
    expect(await autoClosePreviousMonth("2026-12-08")).toBe(false);
    expect(await autoClosePreviousMonth("2026-12-01")).toBe(true);
    expect(await autoClosePreviousMonth("2026-12-02")).toBe(false); // もう締めてある
    expect((await listCloses()).find((x) => x.month === "2026-11-01")?.closedBy).toBe("自動");
  });
});
