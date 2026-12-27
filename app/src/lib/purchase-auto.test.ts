// 後仕入れの自動化（テスト用 DB。ショップ・商品・金額は作ったダミー。Claude はまねる）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runClaudeFallbacks } from "@/lib/ai/fallback";
import { getPool, query, withActor } from "@/lib/db";
import type { ParsedOrder } from "@/lib/order-mail";
import { insertDraft } from "@/lib/purchase-drafts";
import { runPurchaseAutomation } from "@/lib/purchase-auto";

const stamp = String(Date.now()).slice(-7);
const order = (no: string, lines: ParsedOrder["lines"], total: number | null, supplierName = `テスト自動ショップ${stamp}`): ParsedOrder => ({
  parser: "ai",
  supplierName,
  orderNo: no,
  orderedOn: "2026-12-20",
  paymentMethod: "card",
  total,
  tax: null,
  lines,
  issues: [],
});
const draft = (o: ParsedOrder, ref: string) => withActor({ kind: "system" }, async (c) => (await insertDraft(c, null, o, "email", ref)) as { ok: true; id: number });

beforeAll(async () => {
  await query(`SELECT 1`);
});
afterAll(async () => {
  await getPool().end();
});

describe("後仕入れの自動化", () => {
  it("下書きを作るときに、仕入先がなければ自動で登録する", async () => {
    const name = `テスト新ショップ${stamp}`;
    const d = await draft(order(`Z${stamp}`, [{ description: "送料", qty: 1, unitPrice: 500, lineTotal: 500, kind: "fee" }], 500, name), `gmail:auto${stamp}z`);
    expect(await query(`SELECT s.auto_created AS auto FROM core.purchase_drafts d JOIN core.suppliers s ON s.id = d.supplier_id WHERE d.id = $1`, [d.id])).toEqual([{ auto: true }]);
  });

  it("読めた注文は自動で確定：仕入先・新しい部品を作り、送料は部品以外。次から同じ商品は覚えた部品にする", async () => {
    const d = await draft(
      order(`A${stamp}`, [
        { description: `テストGPU TG-${stamp}X`, qty: 2, unitPrice: 50000, lineTotal: 100000, kind: "item", hint: { isPart: true, category: "gpu", maker: "テストGPU社", modelNo: `TG-${stamp}X` } },
        { description: "送料", qty: 1, unitPrice: 800, lineTotal: 800, kind: "fee" },
      ], 100800),
      `gmail:auto${stamp}a`,
    );
    const r = await runPurchaseAutomation();
    expect(r.confirmed).toBeGreaterThanOrEqual(1);
    const [p] = await query<{ id: number; total: number; supplier: string; auto: boolean }>(
      `SELECT p.id::int AS id, p.total_amount::int AS total, s.name AS supplier, s.auto_created AS auto FROM core.purchase_drafts d
         JOIN core.purchases p ON p.id = d.purchase_id JOIN core.suppliers s ON s.id = p.supplier_id WHERE d.id = $1`,
      [d.id],
    );
    expect(p).toMatchObject({ total: 100800, supplier: `テスト自動ショップ${stamp}`, auto: true });
    const [m] = await query<{ category: string; maker: string; auto: boolean; serial: boolean }>(
      `SELECT category, maker, auto_created AS auto, serial_required AS serial FROM core.part_models WHERE model_no = $1`,
      [`TG-${stamp}X`],
    );
    expect(m).toEqual({ category: "gpu", maker: "テストGPU社", auto: true, serial: true });
    const lines = await query<{ part: boolean; qty: number }>(`SELECT part_model_id IS NOT NULL AS part, qty FROM core.purchase_lines WHERE purchase_id = $1 ORDER BY id`, [p.id]);
    expect(lines).toEqual([{ part: true, qty: 2 }, { part: false, qty: 1 }]);

    // 同じ商品名は、見立てがなくても覚えた部品にする
    const d2 = await draft(order(`B${stamp}`, [{ description: `テストGPU TG-${stamp}X`, qty: 1, unitPrice: 50000, lineTotal: 50000, kind: "item" }], 50000), `gmail:auto${stamp}b`);
    await runPurchaseAutomation();
    expect(await query(`SELECT status FROM core.purchase_drafts WHERE id = $1`, [d2.id])).toEqual([{ status: "confirmed" }]);
  });

  it("部品のない注文は経費に回す。合計が合わなければ明細の合計で確定し、ToDo で知らせる", async () => {
    const e = await draft(
      order(`C${stamp}`, [{ description: "テスト梱包テープ", qty: 3, unitPrice: 300, lineTotal: 900, kind: "item", hint: { isPart: false, category: "other", maker: null, modelNo: null } }], 900),
      `gmail:auto${stamp}c`,
    );
    const m = await draft(
      order(`D${stamp}`, [{ description: `テストSSD TS-${stamp}`, qty: 1, unitPrice: 9000, lineTotal: 9000, kind: "item", hint: { isPart: true, category: "ssd", maker: null, modelNo: null } }], 9999),
      `gmail:auto${stamp}d`,
    );
    await runPurchaseAutomation();
    expect(await query(`SELECT status, auto_note LIKE '%経費%' AS expense FROM core.purchase_drafts WHERE id = $1`, [e.id])).toEqual([{ status: "discarded", expense: true }]);
    const [mm] = await query<{ status: string; note: string; total: number }>(
      `SELECT d.status, d.auto_note AS note, p.total_amount::int AS total FROM core.purchase_drafts d JOIN core.purchases p ON p.id = d.purchase_id WHERE d.id = $1`,
      [m.id],
    );
    expect(mm.status).toBe("confirmed");
    expect(mm.total).toBe(9000);
    expect(mm.note).toContain("合いません");
    // ToDo は仕入れごと（前は全体で1つだけで、2件目が出なかった）
    const m2 = await draft(
      order(`D2${stamp}`, [{ description: `テストSSD TS-${stamp}`, qty: 2, unitPrice: 9000, lineTotal: 18000, kind: "item" }], 17000),
      `gmail:auto${stamp}d2`,
    );
    await runPurchaseAutomation();
    expect(
      await query(
        `SELECT t.status, t.description LIKE '%：/purchases/' || d.purchase_id AS link FROM core.purchase_drafts d JOIN core.tasks t ON t.source_ref = 'purchase:mismatch:' || d.purchase_id WHERE d.id = ANY($1) ORDER BY d.id`,
        [[m.id, m2.id]],
      ),
    ).toEqual([{ status: "todo", link: true }, { status: "todo", link: true }]);
  });

  it("見立てのない明細は仕分けの仕事を積んで待つ。事務所の LLM で失敗したら Claude に回し、仕分けができたら確定する", async () => {
    const d = await draft(order(`E${stamp}`, [{ description: `テストメモリ TMEM-${stamp}`, qty: 2, unitPrice: 4000, lineTotal: 8000, kind: "item" }], 8000), `gmail:auto${stamp}e`);
    await runPurchaseAutomation();
    expect(await query(`SELECT status FROM core.purchase_drafts WHERE id = $1`, [d.id])).toEqual([{ status: "open" }]);
    const [job] = await query<{ id: number }>(`SELECT id::int AS id FROM core.ai_jobs WHERE kind = 'classify_purchase_lines' AND subject_id = $1 AND status = 'queued'`, [d.id]);
    expect(job).toBeDefined();
    // 事務所の LLM で失敗した
    await query(`UPDATE core.ai_jobs SET status = 'failed', finished_at = now() WHERE id = $1`, [job.id]);
    const asked: string[] = [];
    const fake = async (a: { input: string }) => {
      asked.push(a.input);
      return { ok: true as const, text: `答え：{"lines":[{"index":0,"is_pc_part":true,"category":"memory","maker":"テストメモリ社","model_no":"TMEM-${stamp}"}]}`, aiCallId: 0 };
    };
    // aiCallId 0 は ai_calls にないので、本物の呼び出しの記録を1つ作って使う
    const [call] = await query<{ id: number }>(`SELECT id::int AS id FROM core.ai_calls ORDER BY id DESC LIMIT 1`);
    const r = await runClaudeFallbacks({ claude: (async (a: { input: string }) => ({ ...(await fake(a)), aiCallId: call?.id ?? null })) as never });
    expect(r.done).toBeGreaterThanOrEqual(1);
    expect(asked.some((x) => x.includes(`TMEM-${stamp}`))).toBe(true);
    expect(await query(`SELECT route, status FROM core.ai_jobs WHERE id = $1`, [job.id])).toEqual([{ route: "claude", status: "done" }]);
    await runPurchaseAutomation();
    expect(await query(`SELECT status FROM core.purchase_drafts WHERE id = $1`, [d.id])).toEqual([{ status: "confirmed" }]);
    expect(await query(`SELECT category FROM core.part_models WHERE model_no = $1`, [`TMEM-${stamp}`])).toEqual([{ category: "memory" }]);
  });

  it("途中で止まった仕事は、期限が過ぎたら Claude に回す。読んでいる最中の仕事は回さず、回数を使い切った仕事は失敗にする", async () => {
    const add = async (route: string, lease: string, attempts: number) =>
      (
        await withActor({ kind: "system" }, (c) =>
          c.query<{ id: number }>(
            `INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, status, claimed_by, lease_until, attempts, created_at)
             VALUES ('classify_purchase_lines', $1, 'purchase_draft', 999999, 'claimed', 'test', now() + $2::interval, $3, now() - interval '1 hour') RETURNING id::int AS id`,
            [route, lease, attempts],
          ),
        )
      ).rows[0].id;
    const dead = await add("local", "-1 minute", 1);
    const cut = await add("claude", "-1 minute", 2);
    const busy = await add("local", "5 minutes", 1);
    const spent = await add("claude", "-1 minute", 8);
    await runClaudeFallbacks({ claude: (async () => ({ ok: false, error: "呼ばれない", aiCallId: null })) as never });
    const rows = await query<{ id: number; status: string; error: string | null }>(`SELECT id::int AS id, status, error FROM core.ai_jobs WHERE id = ANY($1) ORDER BY id`, [[dead, cut, busy, spent]]);
    expect(rows.map((r) => r.status)).toEqual(["failed", "failed", "claimed", "failed"]); // 下書きがないので、取ったあと失敗になる
    expect(rows[3].error).toBe("途中で何度も止まりました");
  });
});
