// 仕入れの下書き（メールから作る → 確かめて確定 → 型番の対応を覚える）のテスト
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { getPurchase } from "@/lib/purchasing";
import { amazonMail, amazonTwoOrdersMail, appliedOrderMail, dosparaMail, dosparaShippedMail, joshinMail } from "@/test/mail-fixtures";
import { confirmDraft, createDraftFromMail, discardDraft, getDraft, listOpenDrafts } from "./purchase-drafts";

let owner: number;
let dospara: number;
let b850: number;
let nvme: number;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  dospara = (await query<{ id: number }>("SELECT id FROM core.suppliers WHERE name = 'ドスパラ'"))[0].id;
  b850 = (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'B850-ATX'"))[0].id;
  nvme = (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'NV4-1TB'"))[0].id;
});

afterAll(async () => {
  await getPool().end();
});

describe("メールから下書きを作って確定する", () => {
  let draftId: number;

  it("貼り付けたメールから下書きができる。本文（宛名・住所）は保存しない", async () => {
    const r = await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000101", shipping: 880 }));
    if (!r.ok) throw new Error(r.message);
    draftId = r.id;
    const d = await getDraft(draftId);
    expect(d).toMatchObject({
      parser: "dospara",
      supplierId: dospara,
      orderNo: "EC0000000101",
      orderedOn: "2026-10-30",
      paymentMethod: "card",
      total: 89780,
      issues: [],
      status: "open",
    });
    expect(d?.lines.map((l) => [l.kind, l.suggestedModelId])).toEqual([
      ["item", null],
      ["item", null],
      ["fee", null],
    ]);
    const [row] = await query<{ all: string }>("SELECT row_to_json(d)::text AS all FROM core.purchase_drafts d WHERE id = $1", [
      draftId,
    ]);
    expect(row.all).not.toContain("見本 太郎");
    expect(row.all).not.toContain("大阪府");
    expect((await listOpenDrafts()).map((x) => x.id)).toContain(draftId);
  });

  it("同じ注文の下書きは二重に作らない", async () => {
    const r = await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000101" }));
    expect(r).toEqual({ ok: false, message: "この注文の下書きは、もうあります。", existingDraftId: draftId });
  });

  it("部品を選ばない行があると確定できない", async () => {
    const r = await confirmDraft(owner, draftId, {
      supplierId: dospara,
      orderedOn: "2026-10-30",
      paymentMethod: "card",
      choices: [{ partModelId: b850 }, { partModelId: 0 }, { other: true }],
    });
    expect(r).toEqual({ ok: false, message: "2行目：部品を選んでください。" });
  });

  it("確定すると仕入れになり、明細・合計・消費税がそろう。選んだ型番を覚える", async () => {
    const r = await confirmDraft(owner, draftId, {
      supplierId: dospara,
      orderedOn: "2026-10-30",
      paymentMethod: "card",
      choices: [{ partModelId: b850 }, { partModelId: nvme }, { other: true }],
    });
    if (!r.ok) throw new Error(r.message);
    const p = await getPurchase(r.purchaseId);
    expect(p).toMatchObject({ supplier: "ドスパラ", orderNo: "EC0000000101", total: 89780, tax: 8162, status: "ordered" });
    expect(p?.lines.map((l) => [l.model?.id ?? null, l.qty, l.unitPrice])).toEqual([
      [b850, 2, 24980],
      [nvme, 3, 12980],
      [null, 1, 880],
    ]);
    expect(await getDraft(draftId)).toMatchObject({ status: "confirmed", purchaseId: r.purchaseId });
    // 二度は確定できない
    expect(
      await confirmDraft(owner, draftId, {
        supplierId: dospara,
        orderedOn: "2026-10-30",
        paymentMethod: "card",
        choices: [{ partModelId: b850 }, { partModelId: nvme }, { other: true }],
      }),
    ).toMatchObject({ ok: false });
  });

  it("次の同じ商品は、覚えた型番が最初から選ばれる（全角・空白のちがいも同じ商品と見なす）", async () => {
    const r = await createDraftFromMail(
      owner,
      dosparaMail({
        orderNo: "EC0000000102",
        items: [
          { name: "メーカーC  B850 ATX (B850 AM5 ATX)", unit: 24980, qty: 1 },
          { name: "新しい商品 XYZ", unit: 1000, qty: 1 },
        ],
      }),
    );
    if (!r.ok) throw new Error(r.message);
    expect((await getDraft(r.id))?.lines.map((l) => l.suggestedModelId)).toEqual([b850, null]);
  });

  it("仕入れとして登録済みの注文は、下書きにしない", async () => {
    const r = await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000101" }));
    expect(r).toMatchObject({ ok: false, message: "この注文は、もう仕入れとして登録されています。" });
  });
});

describe("合計が合わないとき・捨てるとき", () => {
  // 前は「確定しない」だった。自動で確定するときと同じく、明細の合計で確定して ToDo を出す決まりに変えた（2026年12月の決定。docs/purchase-fix-design.md）
  it("メールの合計と明細の合計が合わなくても、明細の合計で確定する。税は計算し直し、両方の金額を残し、ToDo を出す", async () => {
    const r = await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000103", total: 80000 }));
    if (!r.ok) throw new Error(r.message);
    expect((await getDraft(r.id))?.issues).toHaveLength(1);
    // メールに 80,000円の分の消費税が書いてあったとしても、使わない
    await query(`UPDATE core.purchase_drafts SET tax_amount = 7273 WHERE id = $1`, [r.id]);
    const c = await confirmDraft(owner, r.id, {
      supplierId: dospara,
      orderedOn: "2026-10-30",
      paymentMethod: "card",
      choices: [{ partModelId: b850 }, { partModelId: nvme }],
    });
    if (!c.ok) throw new Error(c.message);
    expect(await getPurchase(c.purchaseId)).toMatchObject({ total: 88_900, tax: 8_082 });
    expect(await query(`SELECT status, auto_note AS note FROM core.purchase_drafts WHERE id = $1`, [r.id])).toEqual([
      { status: "confirmed", note: "人が確定しました。明細の合計（88,900円）がメールの合計（80,000円）と合いません。明細の合計で登録しました。" },
    ]);
    expect(await query(`SELECT title, description AS text, status FROM core.tasks WHERE source_ref = $1`, [`purchase:mismatch:${c.purchaseId}`])).toEqual([
      {
        title: "仕入れの合計がメールとちがいます：ドスパラ（EC0000000103）",
        text: `メールの合計 80,000円、登録した合計 88,900円です。引き落としの額を確かめ、「明細と合計を直す」で直すか、直さなくてよければ「このままでよい」にしてください：/purchases/${c.purchaseId}`,
        status: "todo",
      },
    ]);
  });

  it("合計が合うときは今までどおり：メールの税額を使い、記録も ToDo も残さない", async () => {
    const r = await createDraftFromMail(owner, joshinMail({ orderNo: "66000190" }));
    if (!r.ok) throw new Error(r.message);
    const joshin = (await query<{ id: number }>("SELECT id FROM core.suppliers WHERE name = 'Joshin'"))[0].id;
    const c = await confirmDraft(owner, r.id, { supplierId: joshin, orderedOn: "2026-01-18", paymentMethod: "card", choices: [{ partModelId: b850 }] });
    if (!c.ok) throw new Error(c.message);
    expect(await getPurchase(c.purchaseId)).toMatchObject({ total: 49_960, tax: 4_542 });
    expect(await query(`SELECT auto_note AS note FROM core.purchase_drafts WHERE id = $1`, [r.id])).toEqual([{ note: null }]);
    expect(await query(`SELECT 1 FROM core.tasks WHERE source_ref = $1`, [`purchase:mismatch:${c.purchaseId}`])).toEqual([]);
  });

  it("捨てた下書きは一覧から消え、同じ注文で作り直せる", async () => {
    const r = await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000104" }));
    if (!r.ok) throw new Error(r.message);
    expect(await discardDraft(owner, r.id)).toBe(true);
    expect(await discardDraft(owner, r.id)).toBe(false);
    expect((await listOpenDrafts()).some((d) => d.id === r.id)).toBe(false);
    expect(await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000104" }))).toMatchObject({ ok: true });
  });

  it("対応していないメールや空の本文は、そう伝える", async () => {
    expect(await createDraftFromMail(owner, "こんにちは")).toMatchObject({ ok: false, message: expect.stringContaining("対応しているショップ") });
    expect(await createDraftFromMail(owner, "  ")).toMatchObject({ ok: false, message: "メールの本文を貼り付けてください。" });
  });
});

describe("Joshin と Amazon のメール", () => {
  it("Joshin：メールの「うち消費税」をそのまま仕入れの消費税にする。型番の対応はショップの商品番号で覚える", async () => {
    const r = await createDraftFromMail(owner, joshinMail({ orderNo: "66000101" }));
    if (!r.ok) throw new Error(r.message);
    const d = await getDraft(r.id);
    expect(d).toMatchObject({ parser: "joshin", total: 49960, tax: 4542, orderedOn: "2026-01-18", issues: [] });
    expect(d?.lines[0].itemKey).toBe("joshin:4500000000001");
    const joshin = (await query<{ id: number }>("SELECT id FROM core.suppliers WHERE name = 'Joshin'"))[0].id;
    expect(d?.supplierId).toBe(joshin);

    const c = await confirmDraft(owner, r.id, {
      supplierId: joshin,
      orderedOn: "2026-01-18",
      paymentMethod: "card",
      choices: [{ partModelId: b850 }],
    });
    if (!c.ok) throw new Error(c.message);
    expect(await getPurchase(c.purchaseId)).toMatchObject({ total: 49960, tax: 4542 });

    // 商品名の書き方が変わっても、商品番号が同じなら同じ商品と見なす
    const r2 = await createDraftFromMail(
      owner,
      joshinMail({ orderNo: "66000102", items: [{ no: "4500000000001", name: "名前が変わった B850", model: "B850-ATX", unit: 24980, qty: 1 }] }),
    );
    if (!r2.ok) throw new Error(r2.message);
    expect((await getDraft(r2.id))?.lines[0].suggestedModelId).toBe(b850);
  });

  it("Amazon：単価×数量で明細を作り、合計が合えば確定できる。商品名が途中までのことを知らせる", async () => {
    const r = await createDraftFromMail(owner, amazonMail({ orderNo: "249-0000101-0000101" }));
    if (!r.ok) throw new Error(r.message);
    const d = await getDraft(r.id);
    expect(d?.issues[0]).toContain("商品名が途中まで");
    const memory = (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'D5-5600-16X2'"))[0].id;
    const amazon = (await query<{ id: number }>("SELECT id FROM core.suppliers WHERE name = 'Amazon'"))[0].id;
    const c = await confirmDraft(owner, r.id, {
      supplierId: amazon,
      orderedOn: "2026-02-23",
      paymentMethod: "card",
      choices: [{ partModelId: memory }, { partModelId: nvme }],
    });
    if (!c.ok) throw new Error(c.message);
    const p = await getPurchase(c.purchaseId);
    expect(p?.lines.map((l) => [l.qty, l.unitPrice])).toEqual([
      [2, 21980],
      [3, 12980],
    ]);
    expect(p?.total).toBe(82900);
  });

  it("1通に注文が2つあれば、下書きを注文ごとに2つ作る。もう一度読んでも増えない", async () => {
    const r = await createDraftFromMail(null, amazonTwoOrdersMail(), { kind: "email", ref: "gmail:18c00000000002a1" });
    if (!r.ok) throw new Error(r.message);
    expect(r.ids).toHaveLength(2);
    const rows = await query<{ no: string; ref: string; total: number }>(
      `SELECT supplier_order_no AS no, source_ref AS ref, total_amount AS total FROM core.purchase_drafts WHERE id = ANY($1) ORDER BY id`,
      [r.ids],
    );
    expect(rows).toEqual([
      { no: "249-0000201-0000201", ref: "gmail:18c00000000002a1", total: 51282 },
      { no: "249-0000202-0000202", ref: "gmail:18c00000000002a1#2", total: 14424 },
    ]);
    expect(await createDraftFromMail(null, amazonTwoOrdersMail(), { kind: "email", ref: "gmail:18c00000000002a2" })).toMatchObject({
      ok: false,
      message: "この注文の下書きは、もうあります。",
    });
  });

  it("発送のお知らせを貼り付けたら、下書きは作らずにそう伝える", async () => {
    expect(await createDraftFromMail(owner, dosparaShippedMail({}))).toMatchObject({
      ok: false,
      message: expect.stringContaining("発送・配達のお知らせのメールです"),
    });
  });

  it("アプライドネット：商品コードで型番の対応を覚える鍵を作る", async () => {
    const r = await createDraftFromMail(owner, appliedOrderMail({ orderNo: "P100000000000000777" }));
    if (!r.ok) throw new Error(r.message);
    const d = await getDraft(r.id);
    expect(d?.lines.map((l) => l.itemKey)).toEqual(["applied:0000-0000000000001-ds", "applied:0000-0000000000002-ds"]);
    expect(d?.orderedOn).toBe("2026-11-24");
  });
  it("一覧にない商品は「新しい部品として登録」で確定でき、部品ができて覚える。部品以外だけでは確定できない", async () => {
    const r0 = await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000199", shipping: 880 }));
    if (!r0.ok) throw new Error(r0.message);
    const d = (await getDraft(r0.id))!;
    expect(
      await confirmDraft(owner, r0.id, { supplierId: dospara, orderedOn: "2026-10-30", paymentMethod: "card", choices: [{ other: true }, { other: true }, { other: true }] }),
    ).toMatchObject({ ok: false, message: "部品の明細が1行もありません。" });
    const r = await confirmDraft(owner, r0.id, {
      supplierId: dospara,
      orderedOn: "2026-10-30",
      paymentMethod: "card",
      choices: [{ newPart: "motherboard" }, { newPart: "ssd" }, { other: true }],
    });
    if (!r.ok) throw new Error(r.message);
    const p = await getPurchase(r.purchaseId);
    const made = p!.lines.filter((l) => l.model).map((l) => l.model!.id);
    expect(made).toHaveLength(2);
    expect(await query(`SELECT category, maker, auto_created AS auto FROM core.part_models WHERE id = ANY($1::bigint[]) ORDER BY id`, [made])).toEqual([
      { category: "motherboard", maker: "不明", auto: true },
      { category: "ssd", maker: "不明", auto: true },
    ]);
    expect(d.lines[0].description).toBeTruthy();
  });

});
