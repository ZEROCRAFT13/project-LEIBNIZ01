// 輸入の買い付けと前払い（テスト用 DB。ダミーの代行業者・買い付け）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import {
  addImportCost,
  addPrepayment,
  agentBalances,
  confirmImportCost,
  createImportPurchase,
  getImportPlan,
  parseImportInput,
  removeImportCost,
  setLineDuty,
} from "@/lib/imports";
import { getPurchase, receiveBulk } from "@/lib/purchasing";

let owner: number;
let agent: number;
let caseModel: number;
let fan: number;
let purchaseId: number;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  agent = (await query<{ id: number }>(`INSERT INTO core.suppliers (name, kind) VALUES ('テスト輸入代行', 'import_agent') RETURNING id`))[0].id;
  caseModel = (await query<{ id: number }>(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required, box_volume_ml, box_weight_g)
     VALUES ('case', 'TEST', 'IMP-CASE', '輸入テストケース', false, 60000, 8000) RETURNING id`,
  ))[0].id;
  fan = (await query<{ id: number }>(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required, box_volume_ml, box_weight_g)
     VALUES ('fan', 'TEST', 'IMP-FAN', '輸入テストファン', false, 1500, 300) RETURNING id`,
  ))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("前払い", () => {
  it("輸入代行にだけ記録できる。未来の日・0円は断る", async () => {
    const shop = (await query<{ id: number }>(`SELECT id FROM core.suppliers WHERE kind = 'shop' LIMIT 1`))[0].id;
    expect(await addPrepayment(owner, { supplierId: String(shop), paidOn: "2026-11-01", amount: "1000", note: "" }, "2026-12-08")).toMatchObject({ ok: false });
    expect(await addPrepayment(owner, { supplierId: String(agent), paidOn: "2026-12-09", amount: "1000", note: "" }, "2026-12-08")).toMatchObject({ ok: false });
    expect(await addPrepayment(owner, { supplierId: String(agent), paidOn: "2026-11-01", amount: "0", note: "" }, "2026-12-08")).toMatchObject({ ok: false });
    expect(
      await addPrepayment(owner, { supplierId: String(agent), paidOn: "2026-11-01", amount: "1,000,000", note: "1回目" }, "2026-12-08"),
    ).toMatchObject({ ok: true });
    expect((await agentBalances()).find((b) => b.id === agent)).toMatchObject({ prepaid: 1_000_000, used: 0, balance: 1_000_000 });
  });
});

describe("買い付けと原価の確定", () => {
  it("買い付けの入力を確かめる", () => {
    expect(parseImportInput({ supplierId: "", orderNo: "", orderedOn: "2026-13-01", lines: [] }, "2026-12-08")).toMatchObject({ ok: false });
    expect(
      parseImportInput({ supplierId: "1", orderNo: " YW-1 ", orderedOn: "2026-11-05", lines: [{ partModelId: "2", qty: "１００", unitPrice: "3,000" }] }, "2026-12-08"),
    ).toEqual({ ok: true, value: { supplierId: 1, orderNo: "YW-1", orderedOn: "2026-11-05", lines: [{ partModelId: 2, qty: 100, unitPrice: 3000 }] } });
  });

  it("ケース 100台・ファン 500個を登録すると、前払いから払った（注文日に支払い済み）。残高が減る", async () => {
    const r = await createImportPurchase(owner, {
      supplierId: agent,
      orderNo: "YW-TEST-1",
      orderedOn: "2026-11-05",
      lines: [
        { partModelId: caseModel, qty: 100, unitPrice: 3000 },
        { partModelId: fan, qty: 500, unitPrice: 200 },
      ],
    });
    if (!r.ok) throw new Error(r.message);
    purchaseId = r.id;
    expect(await getPurchase(purchaseId)).toMatchObject({ kind: "import", paymentMethod: "prepaid", total: 400_000, tax: 0, paidSource: "at_order" });
    expect((await agentBalances()).find((b) => b.id === agent)).toMatchObject({ used: 400_000, balance: 600_000 });
  });

  it("確定する前に入荷した部品の振り分けは 0。諸費用を足すと合計に入る（輸入消費税は消費税の欄に）", async () => {
    const caseLine = (await getPurchase(purchaseId))!.lines[0];
    expect(await receiveBulk(owner, caseLine.id, 40, "")).toMatchObject({ ok: true });
    expect(await addImportCost(owner, purchaseId, "intl_shipping", "150,000", "INV-1")).toMatchObject({ ok: true });
    expect(await addImportCost(owner, purchaseId, "agent_fee", "20000", "")).toMatchObject({ ok: true });
    expect(await addImportCost(owner, purchaseId, "import_vat", "57000", "")).toMatchObject({ ok: true });
    expect(await addImportCost(owner, purchaseId, "postage", "1", "")).toMatchObject({ ok: false });
    expect(await getPurchase(purchaseId)).toMatchObject({ total: 627_000, tax: 57_000 });
    const [{ s }] = await query<{ s: number }>(`SELECT sum(alloc_cost)::int AS s FROM core.part_items WHERE purchase_line_id = $1`, [caseLine.id]);
    expect(s).toBe(0);
  });

  it("見込み：国際送料は容積、代行手数料は商品代で分け、輸入消費税は入れない", async () => {
    const plan = (await getImportPlan(purchaseId))!;
    expect(plan.confirmedAt).toBeNull();
    expect(plan.costs.map((c) => c.basis)).toEqual(["volume", "goods", "none"]);
    expect(plan.goods.map((g) => g.alloc)).toEqual([148_333, 21_667]);
    expect(plan.costTotal).toBe(170_000);
    expect(plan.importVat).toBe(57_000);
    expect(plan.goods[0].unitCost).toBe(3000 + 1483);
  });

  it("書類の関税と、間違えた諸費用を直せる", async () => {
    const plan = (await getImportPlan(purchaseId))!;
    expect(await setLineDuty(owner, plan.goods[0].id, "9000")).toMatchObject({ ok: true });
    expect(await setLineDuty(owner, plan.goods[0].id, "x")).toMatchObject({ ok: false });
    expect(await removeImportCost(owner, plan.costs[1].id)).toMatchObject({ ok: true });
    expect(await addImportCost(owner, purchaseId, "agent_fee", "20000", "")).toMatchObject({ ok: true });
  });

  it("確定すると振り分けを書き込み、先に入荷した40台にも当て直す。そのあとは変えられない", async () => {
    expect(await confirmImportCost(owner, purchaseId)).toMatchObject({ ok: true });
    const p = (await getPurchase(purchaseId))!;
    expect(p.lines[0].alloc).toBe(148_333);
    const allocs = await query<{ a: number }>(`SELECT alloc_cost AS a FROM core.part_items WHERE purchase_line_id = $1`, [p.lines[0].id]);
    expect(allocs).toHaveLength(40);
    expect(allocs.every((x) => x.a === 1483 || x.a === 1484)).toBe(true);
    // 残りの60台は入荷のときに残りを分ける → 全部入ると 148,333 ぴったり
    expect(await receiveBulk(owner, p.lines[0].id, 60, "")).toMatchObject({ ok: true });
    const [{ s }] = await query<{ s: number }>(`SELECT sum(alloc_cost)::int AS s FROM core.part_items WHERE purchase_line_id = $1`, [p.lines[0].id]);
    expect(s).toBe(148_333);
    expect(await addImportCost(owner, purchaseId, "customs_fee", "5000", "")).toMatchObject({ ok: false, message: expect.stringContaining("確定") });
    expect(await confirmImportCost(owner, purchaseId)).toMatchObject({ ok: false });
    expect((await getImportPlan(purchaseId))!.confirmedAt).toBeInstanceOf(Date);
  });
});
