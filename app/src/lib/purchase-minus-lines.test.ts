// 値引き・ポイントの行がある仕入れ（テスト用 DB。ダミーの仕入れ・部品）。行を足す画面は次の PR なので、ここでは DB に直接足す
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { getValuation } from "@/lib/inventory";
import { allocateExtras, splitTax10 } from "@/lib/purchase-calc";
import { closeLine, createPurchase, getPurchase, receiveBulk } from "@/lib/purchasing";

let owner = 0;
let shop = 0;
let model = 0;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  shop = (await query<{ id: number }>("SELECT id FROM core.suppliers WHERE name = 'ドスパラ'"))[0].id;
  model = (await query<{ id: number }>(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('case', 'TEST', 'MINUS-CASE', '値引きテストケース', false) RETURNING id`,
  ))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

/** 11,000円（税抜 10,000円）のケース4個の仕入れに、部品以外の行を足す */
async function buyWith(orderNo: string, extras: { kind: string; description: string; unitPrice: number }[]) {
  const part = { partModelId: model, description: "", qty: 4, unitPrice: 11_000 };
  const id = await createPurchase(owner, { supplierId: shop, orderNo, orderedOn: "2026-11-10", paymentMethod: "card", lines: [part], total: 44_000, tax: 4_000 });
  await withActor({ kind: "user", userId: owner }, async (c) => {
    for (const e of extras)
      await c.query(`INSERT INTO core.purchase_lines (purchase_id, description, qty, unit_price, unit_tax, extra_kind) VALUES ($1, $2, 1, $3, $4, $5)`, [id, e.description, e.unitPrice, splitTax10(e.unitPrice).tax, e.kind]);
    const [alloc] = allocateExtras([part, ...extras.map((e) => ({ partModelId: null, qty: 1, unitPrice: e.unitPrice }))]);
    await c.query(`UPDATE core.purchase_lines SET alloc_excl_tax = $2 WHERE purchase_id = $1 AND part_model_id IS NOT NULL`, [id, alloc]);
  });
  return { id, line: (await getPurchase(id))!.lines.find((l) => l.model)!.id };
}

describe("値引き・ポイントの行がある仕入れ", () => {
  it("在庫の評価：未着品も、入荷した部品も、値引きとポイントを引いた原価になる", async () => {
    const before = await getValuation();
    // 値引き 550円（税抜 500円）＋ポイント 332円（税抜 302円）→ 802円を引く
    const { line } = await buyWith("MINUS-1", [{ kind: "discount", description: "値引き", unitPrice: -550 }, { kind: "points", description: "ポイント", unitPrice: -332 }]);
    const ordered = await getValuation();
    expect(ordered.categories.in_transit.actual - before.categories.in_transit.actual).toBe(39_198);
    expect(await receiveBulk(owner, line, 3, "")).toMatchObject({ ok: true });
    const v = await getValuation();
    const parts = v.categories.parts.actual - before.categories.parts.actual;
    const transit = v.categories.in_transit.actual - before.categories.in_transit.actual;
    expect(parts).toBe(29_398); // 10,000 × 3 − (201＋201＋200)
    expect(parts + transit).toBe(39_198); // 入荷の途中でも、合わせると変わらない
    expect(await receiveBulk(owner, line, 1, "")).toMatchObject({ ok: true });
    expect((await getValuation()).categories.parts.actual - before.categories.parts.actual).toBe(39_198);
  });

  it("届かない分を閉じると原価がマイナスになるときは、理由を伝えて断る。全部閉じるのはできる", async () => {
    const { id, line } = await buyWith("MINUS-2", [{ kind: "discount", description: "値引き", unitPrice: -33_000 }]);
    expect(await closeLine(owner, line, "1", "shortage")).toMatchObject({ ok: true }); // 届く3個は 30,000円 − 30,000円 ＝ 0円
    expect(await closeLine(owner, line, "2", "shortage")).toEqual({ ok: false, message: "届く分の部品の額より、値引きのほうが大きくなるので閉じられません。" });
    expect(await closeLine(owner, line, "4", "cancelled")).toMatchObject({ ok: true });
    expect((await getPurchase(id))!.status).toBe("cancelled");
  });
});
