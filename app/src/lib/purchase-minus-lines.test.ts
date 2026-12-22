// 値引き・ポイントの行がある仕入れ（テスト用 DB。ダミーの仕入れ・部品）。行は「明細と合計を直す」（purchase-fix.ts）で足す
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { getValuation } from "@/lib/inventory";
import { fixPurchase } from "@/lib/purchase-fix";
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
async function buyWith(orderNo: string, extras: { kind: string; description: string; amount: number }[]) {
  const id = await createPurchase(owner, { supplierId: shop, orderNo, orderedOn: "2026-11-10", paymentMethod: "card", lines: [{ partModelId: model, description: "", qty: 4, unitPrice: 11_000 }], total: 44_000, tax: 4_000 });
  const r = await fixPurchase(owner, id, 0, { extras: extras.map((e) => ({ id: null, ...e })), tax: "", reason: "テスト" });
  if (!r.ok) throw new Error(r.message);
  return { id, line: (await getPurchase(id))!.lines.find((l) => l.model)!.id };
}

describe("値引き・ポイントの行がある仕入れ", () => {
  it("在庫の評価：未着品も、入荷した部品も、値引きとポイントを引いた原価になる", async () => {
    const before = await getValuation();
    // 値引き 550円（税抜 500円）＋ポイント 332円（税抜 302円）→ 802円を引く
    const { line } = await buyWith("MINUS-1", [{ kind: "discount", description: "値引き", amount: 550 }, { kind: "points", description: "ポイント", amount: 332 }]);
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
    const { id, line } = await buyWith("MINUS-2", [{ kind: "discount", description: "値引き", amount: 33_000 }]);
    expect(await closeLine(owner, line, "1", "shortage")).toMatchObject({ ok: true }); // 届く3個は 30,000円 − 30,000円 ＝ 0円
    expect(await closeLine(owner, line, "2", "shortage")).toEqual({ ok: false, message: "届く分の部品の額より、値引きのほうが大きくなるので閉じられません。" });
    expect(await closeLine(owner, line, "4", "cancelled")).toMatchObject({ ok: true });
    expect((await getPurchase(id))!.status).toBe("cancelled");
  });
});
