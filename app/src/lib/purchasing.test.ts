// 仕入れの登録と入荷のテスト。db/seeds のダミーデータが入ったDBに対して動かす（在庫と原価の計算: ルール10）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { parsePurchaseInput } from "@/lib/purchase-calc";
import {
  PurchaseError,
  addShipment,
  cancelReceipt,
  closeLine,
  createPurchase,
  findArrival,
  getPurchase,
  listPartModels,
  listPurchases,
  listSuppliers,
  markArrived,
  markPaid,
  markUnpaid,
  receiveBulk,
  receiveSerial,
  removeShipment,
} from "@/lib/purchasing";

let owner: number;
let gpu: number; // RTX5070-A12G（シリアルあり・元箱を保管）
let caseModel: number; // MT-ATX（シリアルなし）
let ssd: number; // NV4-1TB（シリアルあり・元箱なし）
let dospara: number;
let purchaseId: number;

const pm = async (modelNo: string) =>
  (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = $1", [modelNo]))[0].id;

async function lines() {
  const p = await getPurchase(purchaseId);
  if (!p) throw new Error("purchase");
  return { p, gpuLine: p.lines[0], caseLine: p.lines[1], ssdLine: p.lines[2], shipping: p.lines[3] };
}

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  gpu = await pm("RTX5070-A12G");
  caseModel = await pm("MT-ATX");
  ssd = await pm("NV4-1TB");
  dospara = (await listSuppliers()).find((s) => s.name === "ドスパラ")!.id;
});

afterAll(async () => {
  await getPool().end();
});

describe("仕入れを登録する", () => {
  it("仕入先と部品の選択肢が出る", async () => {
    expect((await listSuppliers()).map((s) => s.name)).toContain("ドスパラ");
    const models = await listPartModels();
    expect(models.find((m) => m.id === gpu)).toMatchObject({ category: "gpu", serialRequired: true, keepBox: true });
    expect(models[0].category).toBe("cpu");
  });

  it("明細と合計・消費税が保存され、明細の消費税は単価から計算される", async () => {
    const parsed = parsePurchaseInput(
      {
        supplierId: String(dospara),
        orderNo: "DS-TEST-1",
        orderedOn: "2026-10-30",
        paymentMethod: "card",
        tax: "",
        lines: [
          { partModelId: String(gpu), description: "", qty: "2", unitPrice: "98780" },
          { partModelId: String(caseModel), description: "", qty: "3", unitPrice: "8980" },
          { partModelId: String(ssd), description: "", qty: "1", unitPrice: "12980" },
          { partModelId: null, description: "送料", qty: "1", unitPrice: "880" },
        ],
      },
      "2026-11-01",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join());
    purchaseId = await createPurchase(owner, parsed.value);

    const { p, gpuLine, caseLine, shipping } = await lines();
    expect(p).toMatchObject({ supplier: "ドスパラ", orderNo: "DS-TEST-1", total: 238360, tax: 21669, status: "ordered" });
    // カード払いは注文と同時に支払い済み（仕様書 F3）
    expect(p).toMatchObject({ paidOn: "2026-10-30", paidSource: "at_order", arrivedAt: null });
    expect(gpuLine).toMatchObject({ description: "GeForce RTX 5070 12GB", qty: 2, unitPrice: 98780, unitTax: 8980 });
    expect(caseLine).toMatchObject({ qty: 3, unitPrice: 8980, unitTax: 816 });
    expect(shipping).toMatchObject({ description: "送料", model: null, unitTax: 80 });
    // 送料 880円（税抜 800円）を、部品の行に税抜の金額で振り分ける（179,600：24,492：11,800）
    expect(p.lines.map((l) => l.alloc)).toEqual([665, 91, 44, 0]);
    expect((await listPurchases()).find((r) => r.id === purchaseId)).toMatchObject({
      status: "ordered",
      received: 0,
      expected: 6,
    });
  });

  it("同じ仕入先・同じ注文番号は二重に登録しない（登録済みの仕入れを教える）", async () => {
    const parsed = parsePurchaseInput(
      {
        supplierId: String(dospara),
        orderNo: "DS-TEST-1",
        orderedOn: "2026-10-30",
        paymentMethod: "card",
        tax: "",
        lines: [{ partModelId: String(gpu), description: "", qty: "1", unitPrice: "1" }],
      },
      "2026-11-01",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join());
    const err = await createPurchase(owner, parsed.value).catch((e) => e);
    expect(err).toBeInstanceOf(PurchaseError);
    expect(err.existingId).toBe(purchaseId);
  });

  it("使えない部品を指定したら、仕入れごと登録しない", async () => {
    const before = (await listPurchases()).length;
    await expect(
      createPurchase(owner, {
        supplierId: dospara,
        orderNo: "DS-TEST-2",
        orderedOn: "2026-10-30",
        paymentMethod: "card",
        lines: [{ partModelId: 999999, description: "", qty: 1, unitPrice: 100 }],
        total: 100,
        tax: 9,
      }),
    ).rejects.toThrow("その部品は選べません");
    expect((await listPurchases()).length).toBe(before);
  });
});

describe("入荷する", () => {
  it("元箱を保管する部品は、棚番がないと入荷できない", async () => {
    const { gpuLine } = await lines();
    expect(await receiveSerial(owner, gpuLine.id, "GPU-NEW-001", "")).toMatchObject({ ok: false });
  });

  it("シリアルのない部品（ケース）は、シリアルを読む入荷を断る", async () => {
    const { caseLine } = await lines();
    expect(await receiveSerial(owner, caseLine.id, "X", "")).toMatchObject({ ok: false });
  });

  it("シリアルを読むと1個ずつ入荷し、原価は単価から税抜・税に分けて入る。状態は一部入荷になる", async () => {
    const { gpuLine } = await lines();
    const r = await receiveSerial(owner, gpuLine.id, "ｇｐｕ－ｎｅｗ－００１", "ｂ－０７");
    expect(r).toEqual({ ok: true, message: "GeForce RTX 5070 12GB（GPU-NEW-001）を入荷しました。元箱は B-07 へ。" });
    const [item] = await query<{ cost_excl_tax: number; cost_tax: number; box_kept: boolean; box_location: string; status: string }>(
      "SELECT cost_excl_tax, cost_tax, box_kept, box_location, status FROM core.part_items WHERE serial_no = 'GPU-NEW-001'",
    );
    expect(item).toEqual({ cost_excl_tax: 89800, cost_tax: 8980, box_kept: true, box_location: "B-07", status: "in_stock" });
    const [alloc] = await query<{ alloc_cost: number }>("SELECT alloc_cost FROM core.part_items WHERE serial_no = 'GPU-NEW-001'");
    expect(alloc.alloc_cost).toBe(333); // 665円を2個で：先に入荷した方が 333円
    expect((await lines()).p.status).toBe("partially_received");
  });

  it("同じシリアルを2回読んだら断る", async () => {
    const { gpuLine } = await lines();
    const r = await receiveSerial(owner, gpuLine.id, "GPU-NEW-001", "B-07");
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("もう入荷済み") });
  });

  it("JAN（数字だけ・チェックデジットが合う）を読んだら止め、部品の JAN として覚える。ほかの部品の JAN なら知らせる", async () => {
    const { gpuLine, ssdLine } = await lines();
    const ean = (body: string) => body + ((10 - (body.split("").reverse().reduce((t, d, i) => t + Number(d) * (i % 2 === 0 ? 3 : 1), 0) % 10)) % 10);
    const jan = ean("499999990001");
    const other = ean("499999990002");
    const [g] = await query<{ id: number }>(`SELECT part_model_id::int AS id FROM core.purchase_lines WHERE id = $1`, [gpuLine.id]);
    const [sd] = await query<{ id: number }>(`SELECT part_model_id::int AS id FROM core.purchase_lines WHERE id = $1`, [ssdLine.id]);
    await query(`UPDATE core.part_models SET jan_code = NULL WHERE id = ANY($1::bigint[])`, [[g.id, sd.id]]);
    expect(await receiveSerial(owner, gpuLine.id, jan, "B-07")).toMatchObject({ ok: false, message: expect.stringContaining("JAN として覚えました") });
    expect(await query(`SELECT jan_code FROM core.part_models WHERE id = $1`, [g.id])).toEqual([{ jan_code: jan }]);
    expect(await receiveSerial(owner, gpuLine.id, jan, "B-07")).toMatchObject({ ok: false, message: expect.stringContaining("JANコード") });
    expect(await receiveSerial(owner, gpuLine.id, other, "B-07")).toMatchObject({ ok: false, digitsHint: true });
    // SSD の明細で GPU の JAN を読んだ → ちがう部品
    expect(await receiveSerial(owner, ssdLine.id, jan, "")).toMatchObject({ ok: false, message: expect.stringContaining("ちがう部品") });
    await query(`UPDATE core.part_models SET jan_code = NULL WHERE id = $1`, [g.id]);
  });

  it("明細の数を超えては入荷できない", async () => {
    const { gpuLine } = await lines();
    expect(await receiveSerial(owner, gpuLine.id, "GPU-NEW-002", "B-08")).toMatchObject({ ok: true });
    const r = await receiveSerial(owner, gpuLine.id, "GPU-NEW-003", "B-08");
    expect(r).toEqual({ ok: false, message: "仕入れの数（2個）より多くは入荷できません" });
  });

  it("シリアルのない部品は数でまとめて入荷する。多すぎるとまとめて断る", async () => {
    const { caseLine } = await lines();
    expect(await receiveBulk(owner, caseLine.id, 4, "")).toMatchObject({ ok: false });
    expect((await lines()).caseLine.items).toHaveLength(0);
    expect(await receiveBulk(owner, caseLine.id, 3, "")).toEqual({ ok: true, message: "ミドルタワー ATX を 3個 入荷しました。" });
    const items = (await lines()).caseLine.items;
    expect(items).toHaveLength(3);
    expect(items.every((i) => i.serialNo === null && i.boxLocation === null)).toBe(true);
    const allocs = await query<{ alloc_cost: number }>(
      "SELECT alloc_cost FROM core.part_items WHERE purchase_line_id = $1 ORDER BY id",
      [caseLine.id],
    );
    expect(allocs.map((a) => a.alloc_cost)).toEqual([31, 30, 30]); // 91円を3個で
  });

  it("シリアルのある部品は、まとめて入荷できない", async () => {
    const { ssdLine } = await lines();
    expect(await receiveBulk(owner, ssdLine.id, 1, "")).toMatchObject({ ok: false });
  });

  it("送料の明細には入荷できない", async () => {
    const { shipping } = await lines();
    expect(await receiveSerial(owner, shipping.id, "X", "")).toMatchObject({ ok: false });
    expect(await receiveBulk(owner, shipping.id, 1, "")).toMatchObject({ ok: false });
  });

  it("全部そろうと入荷済みになり、在庫に入る", async () => {
    const { ssdLine } = await lines();
    expect(await receiveSerial(owner, ssdLine.id, "S6Z-NEW-1", "")).toMatchObject({ ok: true });
    expect((await lines()).p.status).toBe("received");
    expect((await listPurchases()).find((r) => r.id === purchaseId)).toMatchObject({ received: 6, expected: 6 });
    const [stock] = await query<{ n: number }>(
      "SELECT count(*)::int AS n FROM core.part_items WHERE part_model_id = $1 AND status = 'in_stock' AND serial_no LIKE 'GPU-NEW-%'",
      [gpu],
    );
    expect(stock.n).toBe(2);
  });

  it("読み間違えた入荷は取り消せて、状態が一部入荷に戻る", async () => {
    const { ssdLine } = await lines();
    const r = await cancelReceipt(owner, ssdLine.items[0].id);
    expect(r).toEqual({ ok: true, message: "入荷を取り消しました（S6Z-NEW-1）。" });
    expect((await lines()).p.status).toBe("partially_received");
  });

  it("組立に使った部品の入荷は取り消せない", async () => {
    const [used] = await query<{ id: number }>(
      "SELECT part_item_id AS id FROM core.unit_parts WHERE removed_at IS NULL LIMIT 1",
    );
    expect(await cancelReceipt(owner, used.id)).toMatchObject({ ok: false });
  });

  it("JANコードを読んだら、シリアルを読むように言う（JANが登録されている部品）", async () => {
    const psu = await pm("GD850");
    const parsed = parsePurchaseInput(
      {
        supplierId: String(dospara),
        orderNo: "DS-TEST-JAN",
        orderedOn: "2026-10-30",
        paymentMethod: "card",
        tax: "",
        lines: [{ partModelId: String(psu), description: "", qty: "1", unitPrice: "16980" }],
      },
      "2026-11-01",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join());
    const id = await createPurchase(owner, parsed.value);
    const line = (await getPurchase(id))!.lines[0];
    const r = await receiveSerial(owner, line.id, "2000000000022", "C-01");
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("JANコード") });
  });
});

describe("発送（輸送中）と、届いた荷物から仕入れを探す", () => {
  let shipId: number;

  beforeAll(async () => {
    const parsed = parsePurchaseInput(
      {
        supplierId: String(dospara),
        orderNo: "EC0000000001",
        orderedOn: "2026-10-31",
        paymentMethod: "card",
        tax: "",
        lines: [{ partModelId: String(ssd), description: "", qty: "2", unitPrice: "12980" }],
      },
      "2026-11-01",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join());
    shipId = await createPurchase(owner, parsed.value);
  });

  it("発送を登録すると「輸送中」になる。追跡番号はハイフンなしでそろえる", async () => {
    expect(await addShipment(owner, shipId, "yamato", "4444-5555-6666", "2026-11-02")).toEqual({
      ok: true,
      message: "追跡番号 444455556666 を登録しました。",
    });
    const p = (await getPurchase(shipId))!;
    expect(p.status).toBe("in_transit");
    expect(p.shipments).toEqual([
      { id: expect.any(Number), carrier: "yamato", trackingNo: "444455556666", expectedOn: "2026-11-02", deliveredAt: null },
    ]);
  });

  it("2個口目も登録できる。同じ追跡番号は二重に登録しない。おかしな入力は断る", async () => {
    expect(await addShipment(owner, shipId, "yamato", "444455556667", null)).toMatchObject({ ok: true });
    expect(await addShipment(owner, shipId, "yamato", "444455556666", null)).toMatchObject({ ok: false });
    expect(await addShipment(owner, shipId, "pigeon", "444455556668", null)).toMatchObject({ ok: false });
    expect(await addShipment(owner, shipId, "yamato", "12", null)).toMatchObject({ ok: false });
    expect(await addShipment(owner, shipId, "yamato", "444455556669", "明日")).toMatchObject({ ok: false });
    expect((await getPurchase(shipId))!.shipments).toHaveLength(2);
  });

  it("送り状のバーコードを読むと、その仕入れが見つかり、荷物は「届いた」になる", async () => {
    const r = await findArrival(owner, "a444455556666a");
    expect(r).toEqual({ kind: "shipment", purchaseId: shipId, shipmentId: expect.any(Number) });
    const s = (await getPurchase(shipId))!.shipments.find((x) => x.trackingNo === "444455556666");
    expect(s?.deliveredAt).toBeInstanceOf(Date);
    expect((await getPurchase(shipId))!.status).toBe("arrived"); // 1個口でも届けば到着済み
    // 2個口目はまだ輸送中
    expect((await getPurchase(shipId))!.shipments.find((x) => x.trackingNo === "444455556667")?.deliveredAt).toBeNull();
  });

  it("仕入先の注文番号でも探せる。見つからなければ none", async () => {
    expect(await findArrival(owner, "ec0000000001")).toEqual({ kind: "order", purchaseId: shipId });
    expect(await findArrival(owner, "999999999999")).toEqual({ kind: "none" });
    expect(await findArrival(owner, "  ")).toEqual({ kind: "none" });
  });

  it("入荷すると「一部入荷」→「入荷済み」になり、発送を消しても入荷の状態は変わらない", async () => {
    const line = (await getPurchase(shipId))!.lines[0];
    await receiveSerial(owner, line.id, "S6Z-SHIP-1", "");
    expect((await getPurchase(shipId))!.status).toBe("partially_received");
    await receiveSerial(owner, line.id, "S6Z-SHIP-2", "");
    expect((await getPurchase(shipId))!.status).toBe("received");
    const s = (await getPurchase(shipId))!.shipments[1];
    expect(await removeShipment(owner, s.id)).toMatchObject({ ok: true });
    expect((await getPurchase(shipId))!.status).toBe("received");
  });
});

describe("仕入れの2つの軸：追跡番号のない到着と、振込・代引きの支払い", () => {
  let bankId: number;

  beforeAll(async () => {
    const parsed = parsePurchaseInput(
      {
        supplierId: String(dospara),
        orderNo: "BANK-AXIS-1",
        orderedOn: "2026-10-20",
        paymentMethod: "bank",
        tax: "",
        lines: [{ partModelId: String(caseModel), description: "", qty: "1", unitPrice: "8980" }],
      },
      "2026-11-01",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join());
    bankId = await createPurchase(owner, parsed.value);
  });

  it("振込は未払いで始まり、一覧にも出る", async () => {
    expect(await getPurchase(bankId)).toMatchObject({ status: "ordered", paidOn: null, paidSource: null });
    expect((await listPurchases()).find((r) => r.id === bankId)).toMatchObject({ status: "ordered", paidOn: null });
  });

  it("「届いた」を押すと到着済み。取り消すと到着待ちに戻る", async () => {
    expect(await markArrived(owner, bankId, true)).toMatchObject({ ok: true });
    const p = (await getPurchase(bankId))!;
    expect(p.status).toBe("arrived");
    expect(p.arrivedAt).toBeInstanceOf(Date);
    expect(await markArrived(owner, bankId, false)).toMatchObject({ ok: true });
    expect((await getPurchase(bankId))!.status).toBe("ordered");
    expect(await markArrived(owner, 999999999, true)).toMatchObject({ ok: false });
  });

  it("支払った日は、未来・注文日より前・おかしな日付を断る。空なら今日", async () => {
    expect(await markPaid(owner, bankId, "2026-11-02", "2026-11-01")).toMatchObject({ ok: false, message: expect.stringContaining("未来") });
    expect(await markPaid(owner, bankId, "2026-10-19", "2026-11-01")).toMatchObject({ ok: false, message: expect.stringContaining("注文日より前") });
    expect(await markPaid(owner, bankId, "2026-13-01", "2026-11-01")).toMatchObject({ ok: false });
    expect(await markPaid(owner, bankId, "", "2026-11-01")).toEqual({ ok: true, message: "2026-11-01 に支払い済みにしました。" });
    expect(await getPurchase(bankId)).toMatchObject({ paidOn: "2026-11-01", paidSource: "manual", status: "ordered" });
    expect(await markPaid(owner, bankId, "", "2026-11-01")).toMatchObject({ ok: false, message: expect.stringContaining("もう支払い済み") });
  });

  it("未払いに戻せる。明細と照合して付いたものは戻さない", async () => {
    expect(await markUnpaid(owner, bankId)).toMatchObject({ ok: true });
    expect((await getPurchase(bankId))!.paidOn).toBeNull();
    expect(await markUnpaid(owner, bankId)).toMatchObject({ ok: false });
    await query(`UPDATE core.purchases SET paid_on = '2026-10-25', paid_source = 'statement' WHERE id = $1`, [bankId]);
    expect(await markUnpaid(owner, bankId)).toMatchObject({ ok: false, message: expect.stringContaining("照合") });
  });
});

describe("届かなかった分（欠品・キャンセル）を閉じる", () => {
  let id: number;
  let lineId: number;

  beforeAll(async () => {
    const parsed = parsePurchaseInput(
      {
        supplierId: String(dospara),
        orderNo: "CLOSE-1",
        orderedOn: "2026-10-25",
        paymentMethod: "card",
        tax: "",
        lines: [
          { partModelId: String(caseModel), description: "", qty: "3", unitPrice: "8980" },
          { partModelId: null, description: "送料", qty: "1", unitPrice: "990" },
        ],
      },
      "2026-11-01",
    );
    if (!parsed.ok) throw new Error(parsed.errors.join());
    id = await createPurchase(owner, parsed.value);
    lineId = (await getPurchase(id))!.lines[0].id;
  });

  it("入荷済みの分までは閉じられない。理由がないと閉じない。送料の行は閉じない", async () => {
    expect(await receiveBulk(owner, lineId, 1, "")).toMatchObject({ ok: true });
    expect(await closeLine(owner, lineId, "3", "shortage")).toMatchObject({ ok: false, message: expect.stringContaining("2個 まで") });
    expect(await closeLine(owner, lineId, "1", "lost")).toMatchObject({ ok: false, message: expect.stringContaining("理由") });
    expect(await closeLine(owner, lineId, "-1", "shortage")).toMatchObject({ ok: false });
    const ship = (await getPurchase(id))!.lines[1].id;
    expect(await closeLine(owner, ship, "1", "shortage")).toMatchObject({ ok: false });
  });

  it("1個を欠品で閉じると、残り1個が届けば在庫反映済み。送料は届いた2個に全部乗る", async () => {
    expect(await closeLine(owner, lineId, "１", "shortage")).toEqual({ ok: true, message: "1個を届かない分として閉じました。" });
    expect(await getPurchase(id)).toMatchObject({ status: "partially_received" });
    expect((await getPurchase(id))!.lines[0]).toMatchObject({ closedQty: 1, closedReason: "shortage" });
    expect(await receiveBulk(owner, lineId, 2, "")).toMatchObject({ ok: false }); // 届くのはあと1個
    expect(await receiveBulk(owner, lineId, 1, "")).toMatchObject({ ok: true });
    expect((await getPurchase(id))!.status).toBe("received");
    const allocs = await query<{ a: number }>(`SELECT alloc_cost AS a FROM core.part_items WHERE purchase_line_id = $1 ORDER BY id`, [lineId]);
    expect(allocs.map((r) => r.a)).toEqual([450, 450]); // 送料 990円（税抜 900円）を届いた2個で
    expect((await listPurchases()).find((r) => r.id === id)).toMatchObject({ received: 2, expected: 2 });
  });

  it("0 にすると戻り、また在庫反映待ちになる", async () => {
    expect(await closeLine(owner, lineId, "0", "")).toEqual({ ok: true, message: "届かない分の記録を戻しました。" });
    expect(await getPurchase(id)).toMatchObject({ status: "partially_received" });
    expect(await closeLine(owner, lineId, "0", "")).toMatchObject({ ok: false });
  });
});
