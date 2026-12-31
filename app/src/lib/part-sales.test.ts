// 部品の販売（テスト用 DB。部品・取引先はダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getCompanyProfile, saveCompanyProfile } from "@/lib/company";
import { saleDocLines } from "@/lib/company-calc";
import { getPool, query, withActor } from "@/lib/db";
import {
  addSaleItemByCode,
  addSaleItemsByModel,
  cancelPartSale,
  confirmPartSale,
  createPartSale,
  discardDraftSale,
  getPartSale,
  getPartSaleDocument,
  listPartners,
  partSaleMonths,
  removeSaleItem,
  setPartSalePaid,
} from "@/lib/part-sales";

const TODAY = "2026-12-10";
let owner: number;
let partner: number;
let fanModel: number;
let gpuModel: number;

const status = async (serial: string) =>
  (await query<{ status: string }>(`SELECT status FROM core.part_items WHERE serial_no = $1`, [serial]))[0].status;
const fanStock = async () =>
  (await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.part_items WHERE part_model_id = $1 AND status = 'in_stock'`, [fanModel]))[0].n;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await withActor({ kind: "system" }, async (c) => {
    partner = (await c.query<{ id: number }>(`INSERT INTO core.suppliers (name, kind) VALUES ('ダミー別ブランド株式会社', 'partner') RETURNING id`)).rows[0].id;
    fanModel = (
      await c.query<{ id: number }>(
        `INSERT INTO core.part_models (category, maker, model_no, name, jan_code, serial_required) VALUES ('fan', 'TEST', 'SALE-FAN', '販売テストファン', '4900000000017', false) RETURNING id`,
      )
    ).rows[0].id;
    gpuModel = (
      await c.query<{ id: number }>(
        `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('gpu', 'TEST', 'SALE-GPU', '販売テストGPU', true) RETURNING id`,
      )
    ).rows[0].id;
    for (let k = 0; k < 3; k++) {
      await c.query(`INSERT INTO core.part_items (part_model_id, cost_excl_tax, alloc_cost, received_at) VALUES ($1, 1000, 12, now() - make_interval(days => $2))`, [fanModel, 10 - k]);
    }
    await c.query(`INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, alloc_cost) VALUES ($1, 'SALE-GPU-001', 50000, 345)`, [gpuModel]);
    await c.query(`INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax) VALUES ($1, 'SALE-GPU-002', 50000)`, [gpuModel]);
    // 振り分けた諸費用（仕入れの明細なしで入れると 0 になるので、あとから入れる）
    await c.query(`UPDATE core.part_items SET alloc_cost = 12 WHERE part_model_id = $1`, [fanModel]);
    await c.query(`UPDATE core.part_items SET alloc_cost = 345 WHERE serial_no = 'SALE-GPU-001'`);
  });
});
afterAll(async () => {
  await getPool().end();
});

describe("部品の販売", () => {
  let sale: number;

  it("取引先は仕入先の種類が「他社（取引先）」のもの。それ以外の仕入先には作れない", async () => {
    expect((await listPartners()).map((p) => p.name)).toContain("ダミー別ブランド株式会社");
    const shop = (await query<{ id: number }>(`SELECT id FROM core.suppliers WHERE kind = 'shop' LIMIT 1`))[0].id;
    expect(await createPartSale(owner, { partnerId: String(shop), soldOn: TODAY, fee: "", memo: "" }, TODAY)).toMatchObject({ ok: false });
    expect(await createPartSale(owner, { partnerId: String(partner), soldOn: "2026-12-11", fee: "", memo: "" }, TODAY)).toMatchObject({ ok: false });
    const r = await createPartSale(owner, { partnerId: String(partner), soldOn: TODAY, fee: "440", memo: "12月の融通" }, TODAY);
    if (!r.ok) throw new Error(r.message);
    sale = r.id;
  });

  it("シリアルで読むとその部品、JAN で読むと古い在庫から入り、在庫から外れる。シリアルの部品は JAN では入れない", async () => {
    expect(await addSaleItemByCode(owner, sale, "sale-gpu-001")).toMatchObject({ ok: true });
    expect(await status("SALE-GPU-001")).toBe("sold");
    expect(await addSaleItemByCode(owner, sale, "SALE-GPU-001")).toMatchObject({ ok: false, message: expect.stringContaining("在庫にありません") });
    expect(await addSaleItemByCode(owner, sale, "４９０００００００００１７")).toMatchObject({ ok: true });
    expect(await fanStock()).toBe(2);
    expect(await addSaleItemsByModel(owner, sale, gpuModel, "1")).toMatchObject({ ok: false, message: expect.stringContaining("シリアル") });
    expect(await addSaleItemsByModel(owner, sale, fanModel, "3")).toMatchObject({ ok: false, message: expect.stringContaining("2個") });
    expect(await addSaleItemsByModel(owner, sale, fanModel, "1")).toMatchObject({ ok: true });
    expect(await addSaleItemByCode(owner, sale, "NO-SUCH-CODE")).toMatchObject({ ok: false });
  });

  it("下書きでは見込みの合計を出す。外すと在庫に戻る", async () => {
    let d = (await getPartSale(sale))!;
    expect(d.items).toHaveLength(3);
    // GPU 50,345 ＋ ファン 1,012 × 2 = 52,369。税 5,236（切り捨て）。手数料 440
    expect(d.preview).toEqual({ subtotal: 52369, tax: 5236, total: 58045 });
    const fan = d.items.find((i) => i.modelNo === "SALE-FAN")!;
    expect(await removeSaleItem(owner, sale, fan.id)).toMatchObject({ ok: true });
    expect(await fanStock()).toBe(2);
    d = (await getPartSale(sale))!;
    expect(d.preview).toEqual({ subtotal: 51357, tax: 5135, total: 56932 });
  });

  it("確定すると値段が固まり、部品を足したり外したりできない。入金を記録すると取り消せない", async () => {
    expect(await confirmPartSale(owner, sale)).toMatchObject({ ok: true, message: "確定しました。請求額は 56,932円です。" });
    const d = (await getPartSale(sale))!;
    expect(d).toMatchObject({ status: "confirmed", subtotal: 51357, tax: 5135, fee: 440, total: 56932, preview: null });
    expect(d.items.map((i) => i.price).sort()).toEqual([1012, 50345]);
    expect(await addSaleItemByCode(owner, sale, "SALE-GPU-002")).toMatchObject({ ok: false });
    expect(await removeSaleItem(owner, sale, d.items[0].id)).toMatchObject({ ok: false });
    expect(await setPartSalePaid(owner, sale, "2026-12-10", TODAY)).toMatchObject({ ok: true });
    expect(await cancelPartSale(owner, sale)).toMatchObject({ ok: false, message: expect.stringContaining("入金") });
  });

  it("書類（納品書・請求書・CSV）には、確定した値段と合計をそのまま使う。明細のまとめの合計は小計と同じ", async () => {
    const doc = (await getPartSaleDocument(sale))!;
    expect(doc).toMatchObject({ partner: "ダミー別ブランド株式会社", subtotal: 51357, tax: 5135, fee: 440, total: 56932 });
    expect(doc.items.map((i) => [i.modelNo, i.serialNo, i.price, i.janCode])).toEqual([
      ["SALE-FAN", null, 1012, "4900000000017"],
      ["SALE-GPU", "SALE-GPU-001", 50345, null],
    ]);
    expect(saleDocLines(doc.items).reduce((t, l) => t + l.amount, 0)).toBe(doc.subtotal);
    // 下書きは書類にしない
    const draft = await createPartSale(owner, { partnerId: partner, soldOn: TODAY, fee: "0", memo: "" }, TODAY);
    if (!draft.ok) throw new Error(draft.message);
    expect(await getPartSaleDocument(draft.id)).toBeNull();
    await discardDraftSale(owner, draft.id);
  });

  it("自社の情報は1つだけ。保存し直すと上書きされ、空にした項目は消える（変えた記録はデータベースのテストで確かめる）", async () => {
    expect(await saveCompanyProfile(owner, { name: "" })).toMatchObject({ ok: false });
    expect(await saveCompanyProfile(owner, { name: "テスト商会", postalCode: "1000001", invoiceRegNo: "T1234567890123" })).toMatchObject({ ok: true });
    expect(await saveCompanyProfile(owner, { name: "テスト商会", representative: "代表 テスト 太郎", paymentTermsDays: "45", bankAccount: "テスト銀行 本店 普通 0000000" })).toMatchObject({ ok: true });
    expect(await getCompanyProfile()).toMatchObject({ name: "テスト商会", postalCode: null, invoiceRegNo: null, paymentTermsDays: 45, bankAccount: "テスト銀行 本店 普通 0000000" });
  });

  it("入金の記録を外せば取り消せて、部品は在庫に戻る。戻した部品はまた売れる", async () => {
    expect(await setPartSalePaid(owner, sale, null, TODAY)).toMatchObject({ ok: true });
    expect(await cancelPartSale(owner, sale)).toMatchObject({ ok: true });
    expect(await status("SALE-GPU-001")).toBe("in_stock");
    expect(await fanStock()).toBe(3);
    const r = await createPartSale(owner, { partnerId: String(partner), soldOn: TODAY, fee: "", memo: "" }, TODAY);
    if (!r.ok) throw new Error(r.message);
    expect(await addSaleItemByCode(owner, r.id, "SALE-GPU-001")).toMatchObject({ ok: true });
    expect(await confirmPartSale(owner, r.id)).toMatchObject({ ok: true });
    expect(await getPartSale(r.id)).toMatchObject({ subtotal: 50345, tax: 5034, total: 55379 });
    // 月ごと：取り消した販売は入れない。売上 = 小計 ＋ 振込手数料（0）、原価 = 部品の原価
    const dec = (await partSaleMonths(["2026-12"])).filter((m) => m.revenue === 50345);
    expect(dec).toEqual([{ month: "2026-12", revenue: 50345, cost: 50345 }]);
  });

  it("下書きを捨てると部品は在庫に戻る。空の下書きは確定できない", async () => {
    const r = await createPartSale(owner, { partnerId: String(partner), soldOn: TODAY, fee: "", memo: "" }, TODAY);
    if (!r.ok) throw new Error(r.message);
    expect(await confirmPartSale(owner, r.id)).toMatchObject({ ok: false, message: "部品が入っていません。" });
    expect(await addSaleItemByCode(owner, r.id, "SALE-GPU-002")).toMatchObject({ ok: true });
    expect(await discardDraftSale(owner, r.id)).toMatchObject({ ok: true });
    expect(await status("SALE-GPU-002")).toBe("in_stock");
    expect(await getPartSale(r.id)).toBeNull();
  });
});
