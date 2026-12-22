// 国内の仕入れの「明細と合計を直す」（テスト用 DB。仕入れ・明細・金額は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor, type Actor } from "@/lib/db";
import { fixPurchase, getFixView, keepPurchase } from "@/lib/purchase-fix";
import { listMismatchedPurchases } from "@/lib/purchase-mismatch";
import { closeLine, createPurchase, getPurchase, receiveBulk } from "@/lib/purchasing";
import { addStatementName, autoMatchStatements, matchStatement } from "@/lib/statement-matching";

const stamp = String(Date.now()).slice(-7);
let owner = 0;
let shop = 0;
let model = 0;
let wallet = 0;
let seq = 0;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  shop = (await query<{ id: number }>(`INSERT INTO core.suppliers (name, kind) VALUES ($1, 'shop') RETURNING id`, [`直すテスト店${stamp}`]))[0].id;
  model = (await query<{ id: number }>(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('case', 'TEST', $1, '直すテストケース', false) RETURNING id`, [`FIX-CASE-${stamp}`],
  ))[0].id;
  wallet = (await query<{ id: number }>(
    `INSERT INTO core.freee_walletables (company_id, freee_id, type, name, enabled) VALUES (7000032, $1, 'credit_card', '直すテストカード', true) RETURNING id`, [Number(stamp)],
  ))[0].id;
  await addStatementName(owner, shop, `ナオステスト${stamp}`);
});
afterAll(async () => {
  await getPool().end();
});

/** 税込 9,000円のケース2個（合計 18,000円）の仕入れ。メールの合計があれば、確定した下書きも付ける */
async function buy(mailTotal?: number) {
  const orderNo = `FIX-${stamp}-${++seq}`;
  const id = await createPurchase(owner, { supplierId: shop, orderNo, orderedOn: "2026-11-28", paymentMethod: "card", lines: [{ partModelId: model, description: "", qty: 2, unitPrice: 9000 }], total: 18_000, tax: 1_636 });
  if (mailTotal !== undefined)
    await query(`INSERT INTO core.purchase_drafts (source, source_ref, parser, supplier_id, supplier_order_no, total_amount, lines, status, purchase_id) VALUES ('email', $1, 'ai', $2, $1, $3, '[]', 'confirmed', $4)`, [orderNo, shop, mailTotal, id]);
  return { id, line: (await getPurchase(id))!.lines[0].id };
}
/** 引き落としの明細 */
const charge = async (amount: number) =>
  (await query<{ id: number }>(
    `INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description) VALUES ($1, 'credit_card', $2, '2026-11-29', 'expense', $3, $4) RETURNING id`,
    [wallet, Number(stamp) * 100 + ++seq, amount, `ナオステスト${stamp}`],
  ))[0].id;
const extra = (kind: string, amount: number, id: number | null = null) => ({ id, kind, amount, description: "" });
const fix = (id: number, extras: unknown[], lastId = 0, more: Record<string, unknown> = {}) => fixPurchase(owner, id, lastId, { extras, tax: "", reason: "引き落としと合わない", ...more });
const costs = (line: number) => query<{ c: number }>(`SELECT cost_excl_tax + alloc_cost AS c FROM core.part_items WHERE purchase_line_id = $1 ORDER BY id`, [line]).then((r) => r.map((x) => x.c));
const log = (id: number) =>
  query<{ id: number; kind: string; reason: string; by: number; before: { total: number; tax: number; lines: unknown[] }; after: { total: number; tax: number; lines: { kind: string | null; unitPrice: number }[] } }>(
    `SELECT id, kind, reason, created_by AS by, before, after FROM core.purchase_corrections WHERE purchase_id = $1 ORDER BY id`, [id],
  );

describe("直せる状態", () => {
  it("入荷・照合の途中でも直せる：原価を当て直し、照合した額と合えば支払い済み（明細と照合）になる", async () => {
    const { id, line } = await buy();
    expect(await receiveBulk(owner, line, 2, "")).toMatchObject({ ok: true });
    expect(await matchStatement(owner, await charge(17_500), id)).toMatchObject({ ok: true });
    expect(await getPurchase(id)).toMatchObject({ paidSource: "at_order" });
    expect(await fix(id, [extra("discount", 300), extra("points", 200)])).toEqual({ ok: true, message: "直しました（合計 18,000円 → 17,500円）。明細と照合した額と合い、支払い済みになりました。" });
    expect(await getPurchase(id)).toMatchObject({ total: 17_500, tax: 1_591, paidSource: "statement", paidOn: "2026-11-29" });
    expect(await costs(line)).toEqual([7954, 7955]); // 8,182 × 2 − 455（値引き 273 ＋ ポイント 182）
    expect(await query(`SELECT extra_kind AS k, unit_price AS p FROM core.purchase_lines WHERE purchase_id = $1 AND part_model_id IS NULL ORDER BY id`, [id])).toEqual([{ k: "discount", p: -300 }, { k: "points", p: -200 }]);
  });

  it("引き落としのほうが多いときは、合計を合わせると、次の読み込みで自動で照合される", async () => {
    const { id } = await buy();
    const s = await charge(18_800);
    expect(await matchStatement(owner, s, id)).toMatchObject({ ok: false });
    expect(await fix(id, [extra("shipping", 800)])).toMatchObject({ ok: true });
    await autoMatchStatements({ kind: "system" });
    expect(await query(`SELECT match_status AS m, purchase_id AS p FROM core.statement_lines WHERE id = $1`, [s])).toEqual([{ m: "matched", p: id }]);
    expect(await getPurchase(id)).toMatchObject({ paidSource: "statement" });
  });

  it("もう一度直せる。前の記録は残り、だれが・理由・前後の値が分かる", async () => {
    const { id } = await buy();
    await fix(id, [extra("shipping", 800)]);
    const [first] = await log(id);
    const fee = (await getPurchase(id))!.lines[1].id;
    expect(await fix(id, [extra("shipping", 550, fee)], first.id, { reason: "送料の額がちがった", tax: "1,680" })).toMatchObject({ ok: true });
    const all = await log(id);
    expect(all[0]).toEqual(first);
    expect(all.map((x) => [x.kind, x.reason, x.by, x.before.total, x.before.tax, x.after.total, x.after.tax])).toEqual([
      ["fix", "引き落としと合わない", owner, 18_000, 1_636, 18_800, 1_709],
      ["fix", "送料の額がちがった", owner, 18_800, 1_709, 18_550, 1_680],
    ]);
    expect(all[1].after.lines.map((l) => [l.kind, l.unitPrice])).toEqual([[null, 9000], ["shipping", 550]]);
    // 行を全部消すと、元の合計に戻る
    expect(await fix(id, [], all[1].id)).toMatchObject({ ok: true });
    expect((await getPurchase(id))!.lines.map((l) => [l.unitPrice, l.alloc])).toEqual([[9000, 0]]);
  });

  it("自社用に払い出した部品の経費は、払い出したときの額のまま。部品の原価は当て直す", async () => {
    const { id, line } = await buy();
    const [cat] = await query<{ id: number }>(`SELECT id FROM core.expense_categories WHERE active ORDER BY id LIMIT 1`);
    expect(await receiveBulk(owner, line, 2, "")).toMatchObject({ ok: true });
    // ほかのテストの月の経費に混ざらないよう、昔の日付で払い出す
    await withActor({ kind: "user", userId: owner }, (c) =>
      c.query(
        `INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, location, created_by)
         SELECT id, '2020-01-10', cost_excl_tax + alloc_cost, 'テスト', $2, '棚', $3 FROM core.part_items WHERE purchase_line_id = $1`,
        [line, cat.id, owner],
      ),
    );
    expect(await fix(id, [extra("shipping", 220)])).toMatchObject({ ok: true });
    expect(await costs(line)).toEqual([8282, 8282]);
    expect(await query(`SELECT DISTINCT cost FROM core.internal_parts x JOIN core.part_items i ON i.id = x.part_item_id WHERE i.purchase_line_id = $1`, [line])).toEqual([{ cost: 8182 }]);
  });
});

describe("断る状態", () => {
  const unchanged = async (id: number) => {
    expect(await getPurchase(id)).toMatchObject({ total: 18_000, tax: 1_636 });
    expect(await log(id)).toEqual([]);
  };
  it("照合した額より小さくする・ほかの画面で直されたあと・理由なし。記録も残らない", async () => {
    const { id } = await buy();
    await matchStatement(owner, await charge(17_000), id);
    expect(await fix(id, [extra("discount", 1_001)])).toMatchObject({ ok: false, message: expect.stringContaining("先に「口座・カードの明細」で照合を外してください") });
    expect(await fix(id, [extra("discount", 100)], 999)).toMatchObject({ ok: false, message: expect.stringContaining("ほかの画面で直されています") });
    expect(await fix(id, [extra("discount", 100)], 0, { reason: "" })).toMatchObject({ ok: false });
    await unchanged(id);
  });
  it("freee に送ったあと（送ったか分からないものも）。「このままでよい」は付けられる", async () => {
    const { id } = await buy(17_000);
    await withActor({ kind: "user", userId: owner }, (c) =>
      c.query(`INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by) VALUES ('purchase', $1, 7000032, 'unknown', '2026-11-28', 18000, false, '{}', $2)`, [id, owner]));
    expect(await fix(id, [extra("discount", 1000)])).toMatchObject({ ok: false, message: expect.stringContaining("freee で直してください") });
    await unchanged(id);
    expect(await keepPurchase(owner, id, "freee で直した")).toMatchObject({ ok: true });
    expect((await listMismatchedPurchases()).some((r) => r.id === id)).toBe(false);
  });
  it("取消・輸入・ない仕入れ", async () => {
    const { id, line } = await buy();
    await closeLine(owner, line, "2", "cancelled");
    expect(await fix(id, [extra("discount", 1)])).toEqual({ ok: false, message: "取り消した仕入れは直せません。" });
    const [imp] = await query<{ id: number }>(`INSERT INTO core.purchases (supplier_id, ordered_on, total_amount, payment_method, kind) VALUES ($1, '2026-11-28', 1, 'prepaid', 'import') RETURNING id`, [shop]);
    expect(await fix(imp.id, [extra("discount", 1)])).toMatchObject({ ok: false, message: expect.stringContaining("輸入") });
    expect(await fix(0, [])).toMatchObject({ ok: false });
    expect(await fix(999_999_999, [extra("discount", 1)])).toMatchObject({ ok: false });
  });
  it("自動の処理と AI からは、DB が止める", async () => {
    const { id, line } = await buy();
    for (const kind of ["system", "ai"] as const) {
      const run = (sql: string, args: unknown[]) => withActor({ kind } as Actor, (c) => c.query(sql, args));
      await expect(run(`UPDATE core.purchases SET total_amount = 1 WHERE id = $1`, [id])).rejects.toThrow("人だけ");
      await expect(run(`UPDATE core.purchase_lines SET unit_price = 1, unit_tax = 0 WHERE id = $1`, [line])).rejects.toThrow("人だけ");
      await expect(run(`INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) VALUES ($1, 'fix', 'x', '{}', '{}', $2)`, [id, owner])).rejects.toThrow("人だけ");
    }
    await unchanged(id);
  });
});

describe("画面に出すもの", () => {
  it("メールの合計・照合した額・確かめたか・最後の記録。直したら変わる。その番号で続けて直せる", async () => {
    const { id } = await buy(17_500);
    await matchStatement(owner, await charge(17_500), id);
    const v = (await getFixView(id))!;
    expect(v).toMatchObject({ lastId: 0, mailTotal: 17_500, unchecked: true, history: [], sent: false, frozen: { internal: 0, sold: 0 }, current: { total: 18_000, tax: 1_636, matched: 17_500 } });
    expect(v.current.lines).toMatchObject([{ part: true, qty: 2, unitPrice: 9000 }]);
    await fix(id, [extra("shipping", 100)], v.lastId);
    const v2 = (await getFixView(id))!;
    expect(v2).toMatchObject({ lastId: (await log(id))[0].id, unchecked: false, current: { total: 18_100 } });
    expect(await fix(id, [], v2.lastId)).toMatchObject({ ok: true });
  });
  it("記録は新しい順に、名前・理由・前後の値つきで出す。「このままでよい」も出て、確かめた扱いになる", async () => {
    const { id } = await buy(17_500);
    await fix(id, [extra("shipping", 100)]);
    expect(await keepPurchase(owner, id, "このままで合っていた")).toMatchObject({ ok: true });
    const v = (await getFixView(id))!;
    const [{ name }] = await query<{ name: string }>(`SELECT display_name AS name FROM core.users WHERE id = $1`, [owner]);
    expect(v.unchecked).toBe(false);
    expect(v.history).toMatchObject([
      { kind: "keep", reason: "このままで合っていた", by: name, at: expect.any(Date) },
      { kind: "fix", reason: "引き落としと合わない", by: name, before: { total: 18_000, lines: [{ part: true }] }, after: { total: 18_100, lines: [{ part: true }, { kind: "shipping", unitPrice: 100 }] } },
    ]);
  });
  it("自社用に払い出した部品の数、freee に送ったか。手で登録した仕入れにメールの合計はない。輸入は出さない", async () => {
    const [cat] = await query<{ id: number }>(`SELECT id FROM core.expense_categories WHERE active ORDER BY id LIMIT 1`);
    const { id, line } = await buy();
    await receiveBulk(owner, line, 2, "");
    await withActor({ kind: "user", userId: owner }, async (c) => {
      await c.query(
        `INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, location, created_by)
         SELECT min(id), '2020-01-10', 8182, 'テスト', $2, '棚', $3 FROM core.part_items WHERE purchase_line_id = $1`, [line, cat.id, owner]);
      await c.query(`INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by) VALUES ('purchase', $1, 7000032, 'sending', '2026-11-28', 18000, false, '{}', $2)`, [id, owner]);
    });
    expect(await getFixView(id)).toMatchObject({ mailTotal: null, unchecked: false, sent: true, frozen: { internal: 1, sold: 0 } });
    const [imp] = await query<{ id: number }>(`INSERT INTO core.purchases (supplier_id, ordered_on, total_amount, payment_method, kind) VALUES ($1, '2026-11-28', 1, 'prepaid', 'import') RETURNING id`, [shop]);
    expect(await getFixView(imp.id)).toBeNull();
  });
});

describe("合計がちがう仕入れの一覧との関係", () => {
  it("直したもの・このままでよいとしたものは、一覧から外れる。このままでよいは金額を変えない", async () => {
    const [a, b] = [await buy(17_000), await buy(17_000)];
    const ids = async () => (await listMismatchedPurchases()).map((r) => r.id);
    expect(await ids()).toEqual(expect.arrayContaining([a.id, b.id]));
    await fix(a.id, [extra("discount", 1000)]);
    expect(await keepPurchase(owner, b.id, " ")).toMatchObject({ ok: false });
    expect(await keepPurchase(owner, b.id, "メールの合計の読みちがい")).toMatchObject({ ok: true });
    expect((await ids()).filter((x) => x === a.id || x === b.id)).toEqual([]);
    expect(await getPurchase(b.id)).toMatchObject({ total: 18_000, tax: 1_636 });
    expect(await log(b.id)).toMatchObject([{ kind: "keep", reason: "メールの合計の読みちがい" }]);
  });
});
