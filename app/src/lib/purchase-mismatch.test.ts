// メールの合計と、登録した合計がちがう仕入れの一覧（テスト用 DB。ショップ・商品・金額は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import type { ParsedOrder } from "@/lib/order-mail";
import { runPurchaseAutomation } from "@/lib/purchase-auto";
import { confirmDraft, insertDraft } from "@/lib/purchase-drafts";
import { listMismatchedPurchases } from "@/lib/purchase-mismatch";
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
