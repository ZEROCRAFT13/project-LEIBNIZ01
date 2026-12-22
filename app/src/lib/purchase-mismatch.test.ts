// メールの合計と、登録した合計がちがう仕入れの一覧（テスト用 DB。ショップ・商品・金額は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import type { ParsedOrder } from "@/lib/order-mail";
import { runPurchaseAutomation } from "@/lib/purchase-auto";
import { confirmDraft, insertDraft } from "@/lib/purchase-drafts";
import { fixPurchase, keepPurchase } from "@/lib/purchase-fix";
import { closeStaleMismatchTodos, listMismatchedPurchases } from "@/lib/purchase-mismatch";
import { closeLine, getPurchase, receiveBulk } from "@/lib/purchasing";

const stamp = String(Date.now()).slice(-7);
let owner = 0;
let caseModel = 0;

const draft = (no: string, mailTotal: number | null, source: "email" | "paste") => {
  const o: ParsedOrder = {
    parser: "ai", supplierName: `テスト合計ちがい${stamp}`, orderNo: `${no}${stamp}`, orderedOn: "2026-11-28", paymentMethod: "card", total: mailTotal, tax: null,
    lines: [{ description: "テストケース MT-ATX", qty: 2, unitPrice: 9000, lineTotal: 18000, kind: "item", hint: { isPart: true, category: "case", maker: null, modelNo: "MT-ATX" } }],
    issues: [],
  };
  return withActor({ kind: "system" }, async (c) => (await insertDraft(c, null, o, source, source === "email" ? `gmail:mis${no}${stamp}` : null)) as { ok: true; id: number });
};
/** メールから自動で確定し、仕入れの番号を返す */
const auto = async (no: string, mailTotal: number | null) => {
  const d = await draft(no, mailTotal, "email");
  await runPurchaseAutomation();
  return (await query<{ id: number }>(`SELECT purchase_id AS id FROM core.purchase_drafts WHERE id = $1`, [d.id]))[0].id;
};
const find = async (id: number) => (await listMismatchedPurchases()).find((r) => r.id === id);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  caseModel = (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'MT-ATX'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("メールと合計がちがう仕入れの一覧", () => {
  it("自動で確定した分を、両方の金額・自動の印・入荷の数・freee の状態つきで出す（多い・少ないの両方）", async () => {
    const over = await auto("A", 17500);
    const under = await auto("B", 18800);
    expect(await find(over)).toEqual({
      id: over, supplier: `テスト合計ちがい${stamp}`, orderNo: `A${stamp}`, orderedOn: "2026-11-28",
      mailTotal: 17500, total: 18000, auto: true, received: 0, expected: 2, freee: "none",
    });
    expect(await find(under)).toMatchObject({ mailTotal: 18800, total: 18000 });
  });

  it("入荷したあとも、freee に送ったあとも出て、状態が分かる", async () => {
    const id = await auto("C", 17000);
    expect(await receiveBulk(owner, (await getPurchase(id))!.lines[0].id, 1, "")).toMatchObject({ ok: true });
    await withActor({ kind: "user", userId: owner }, (c) =>
      c.query(
        `INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by) VALUES ('purchase', $1, 7000031, 'unknown', '2026-11-28', 18000, false, '{}', $2)`,
        [id, owner],
      ),
    );
    expect(await find(id)).toMatchObject({ freee: "sent", received: 1, expected: 2 });
    await withActor({ kind: "user", userId: owner }, (c) =>
      c.query(`UPDATE core.freee_deals SET status = 'registered', freee_deal_id = $2, registered_at = now() WHERE source_type = 'purchase' AND source_id = $1`, [id, Number(stamp) + 90_000_000]),
    );
    expect(await find(id)).toMatchObject({ freee: "registered" });
  });

  it("合計が合うもの・メールの合計が読めなかったもの・取消にしたものは出ない", async () => {
    const same = await auto("D", 18000);
    expect(await find(same)).toBeUndefined();
    const cancelled = await auto("E", 17000);
    expect(await find(cancelled)).toBeDefined();
    await closeLine(owner, (await getPurchase(cancelled))!.lines[0].id, "2", "cancelled");
    expect(await find(cancelled)).toBeUndefined();
    // 合計が読めなかった下書きは、人が手で確定する
    const d = await draft("F", null, "paste");
    const supplierId = (await query<{ id: number }>(`SELECT supplier_id AS id FROM core.purchase_drafts WHERE id = $1`, [d.id]))[0].id;
    const r = await confirmDraft(owner, d.id, { supplierId, orderedOn: "2026-11-28", paymentMethod: "card", choices: [{ partModelId: caseModel }] });
    if (!r.ok) throw new Error(r.message);
    expect(await find(r.purchaseId)).toBeUndefined();
  });
});

describe("合計がちがう仕入れの ToDo", () => {
  const todo = async (id: number) => (await query<{ status: string; by: string | null }>(`SELECT status, completed_by_kind AS by FROM core.tasks WHERE source_ref = $1`, [`purchase:mismatch:${id}`]))[0];
  const manual = async (no: string, mailTotal: number) => {
    const d = await draft(no, mailTotal, "paste");
    const supplierId = (await query<{ id: number }>(`SELECT supplier_id AS id FROM core.purchase_drafts WHERE id = $1`, [d.id]))[0].id;
    const r = await confirmDraft(owner, d.id, { supplierId, orderedOn: "2026-11-28", paymentMethod: "card", choices: [{ partModelId: caseModel }] });
    if (!r.ok) throw new Error(r.message);
    return r.purchaseId;
  };

  it("同じ注文を自動と手動で確定すると、合計・税・記録・ToDo が同じになる（記録の頭の「自動で／人が」だけちがう）", async () => {
    const view = async (id: number) => {
      const [r] = await query<{ total: number; tax: number; note: string; title: string; text: string; role: string }>(
        `SELECT p.total_amount AS total, p.tax_amount AS tax, d.auto_note AS note, t.title, t.description AS text, t.role_code AS role
           FROM core.purchases p JOIN core.purchase_drafts d ON d.purchase_id = p.id JOIN core.tasks t ON t.source_ref = 'purchase:mismatch:' || p.id WHERE p.id = $1`,
        [id],
      );
      return { ...r, note: r.note.replace(/^(自動で|人が)確定しました。\s*/, ""), title: r.title.replace(/（.*）/, ""), text: r.text.replace(/\d+$/, "") };
    };
    const [a, m] = [await auto("G", 17_000), await manual("H", 17_000)];
    expect(await view(m)).toEqual(await view(a));
    expect(await view(m)).toMatchObject({ total: 18_000, tax: 1_636, note: expect.stringContaining("メールの合計（17,000円）と合いません") });
    // 手で確定した分も一覧に出る（「自動」の印は付かない）
    expect(await find(m)).toMatchObject({ auto: false, mailTotal: 17_000 });
  });

  it("直す・「このままでよい」で、その仕入れの ToDo だけが閉じる。断られたときは閉じない", async () => {
    const [a, b, c] = [await manual("I", 17_000), await manual("J", 17_000), await manual("K", 17_000)];
    expect(await fixPurchase(owner, a, 0, { extras: [{ id: null, kind: "discount", description: "", amount: 99_999 }], tax: "", reason: "x" })).toMatchObject({ ok: false });
    expect(await todo(a)).toMatchObject({ status: "todo" });
    expect(await fixPurchase(owner, a, 0, { extras: [{ id: null, kind: "discount", description: "", amount: 1_000 }], tax: "", reason: "x" })).toMatchObject({ ok: true });
    expect(await keepPurchase(owner, b, "引き落としと同じ")).toMatchObject({ ok: true });
    expect([await todo(a), await todo(b), await todo(c)]).toMatchObject([{ status: "done", by: "user" }, { status: "done", by: "user" }, { status: "todo" }]);
  });

  it("取消にした仕入れの ToDo は、毎日の見回りで閉じる。まだ一覧にあるものは閉じない", async () => {
    const [a, b] = [await manual("L", 17_000), await manual("M", 17_000)];
    await closeLine(owner, (await getPurchase(a))!.lines[0].id, "2", "cancelled");
    await closeStaleMismatchTodos();
    expect([await todo(a), await todo(b)]).toMatchObject([{ status: "done", by: "system" }, { status: "todo" }]);
  });

  it("前の「全体で1つ」の ToDo は、一覧が空になるまで残し、空になったら見回りで閉じる", async () => {
    await withActor({ kind: "system" }, (c) => c.query(`INSERT INTO core.tasks (title, role_code, source_kind, source_ref) VALUES ('前の ToDo', 'factory_manager', 'system', 'purchase-auto:mismatch')`));
    const old = async () => (await query<{ status: string }>(`SELECT status FROM core.tasks WHERE source_ref = 'purchase-auto:mismatch' ORDER BY id DESC LIMIT 1`))[0].status;
    await manual("N", 17_000);
    await closeStaleMismatchTodos();
    expect(await old()).toBe("todo");
    for (const r of await listMismatchedPurchases()) await keepPurchase(owner, r.id, "テストの片づけ");
    await closeStaleMismatchTodos();
    expect(await old()).toBe("done");
  });
});
