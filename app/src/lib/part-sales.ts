import "server-only";
import type { PoolClient } from "pg";
import { query, withActor } from "@/lib/db";
import { parseFee, saleTotals, type SaleItemCost } from "@/lib/part-sale-calc";
import { isDate } from "@/lib/purchase-calc";
import type { PartSaleMonth } from "@/lib/sales-summary-calc";

// 部品の販売（別法人の取引先へ、部品を原価＋振込手数料で売る）。金額の決め方は part-sale-calc、部品の状態は DB の trigger（0043）。
// 下書き → 部品を入れる（在庫から外れる）→ 確定（値段が固まる）→ 入金を確認。入金前なら取り消して在庫に戻せる。

type Result = { ok: true; message: string } | { ok: false; message: string };

export type Partner = { id: number; name: string };

/** 取引先（仕入先の種類が「他社（取引先）」） */
export async function listPartners(): Promise<Partner[]> {
  return query<Partner>(`SELECT id, name FROM core.suppliers WHERE kind = 'partner' ORDER BY name`);
}

export async function createPartSale(
  actorId: number,
  input: { partnerId: unknown; soldOn: unknown; fee: unknown; memo: unknown },
  today: string,
): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  const soldOn = typeof input.soldOn === "string" ? input.soldOn : "";
  if (!isDate(soldOn) || soldOn > today) return { ok: false, message: "日付を正しく入れてください（今日より先の日は入れられません）。" };
  const fee = parseFee(input.fee);
  if (!fee.ok) return fee;
  const memo = typeof input.memo === "string" ? input.memo.normalize("NFKC").trim() : "";
  if (memo.length > 200) return { ok: false, message: "メモは200文字までです。" };
  const partnerId = Number(input.partnerId);
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const p = await c.query(`SELECT 1 FROM core.suppliers WHERE id = $1 AND kind = 'partner'`, [partnerId]);
    if (p.rowCount !== 1) return { ok: false, message: "取引先を選んでください（仕入先の種類が「他社（取引先）」のもの）。" };
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.part_sales (partner_id, sold_on, fee_amount, memo, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [partnerId, soldOn, fee.value, memo, actorId],
    );
    return { ok: true, id: r.rows[0].id };
  });
}

async function lockDraft(c: PoolClient, saleId: number): Promise<string | null> {
  const r = await c.query<{ status: string }>(`SELECT status FROM core.part_sales WHERE id = $1 FOR UPDATE`, [saleId]);
  if (!r.rows[0]) return "その販売はありません。";
  if (r.rows[0].status !== "draft") return "確定した販売は変えられません（取り消してから作り直してください）。";
  return null;
}

/** バーコード（シリアルか JAN）で部品を1個入れる。JAN はシリアルのない部品だけで、古い在庫から */
export async function addSaleItemByCode(actorId: number, saleId: number, raw: unknown): Promise<Result> {
  const code = typeof raw === "string" ? raw.normalize("NFKC").trim().toUpperCase() : "";
  if (code === "" || code.length > 100) return { ok: false, message: "バーコードを読んでください。" };
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const err = await lockDraft(c, saleId);
    if (err) return { ok: false, message: err };
    const bySerial = await c.query<{ id: number; name: string; status: string; asset_class: string }>(
      `SELECT p.id, pm.name, p.status, p.asset_class FROM core.part_items p JOIN core.part_models pm ON pm.id = p.part_model_id
        WHERE upper(p.serial_no) = $1 FOR UPDATE OF p`,
      [code],
    );
    let item: { id: number; name: string } | null = null;
    if (bySerial.rows.length > 0) {
      const ok = bySerial.rows.filter((r) => r.status === "in_stock" && r.asset_class === "parts_inventory");
      if (ok.length !== 1) {
        return { ok: false, message: ok.length > 1 ? `シリアル ${code} の部品が2つ以上あります。` : `${bySerial.rows[0].name}（${code}）は在庫にありません。` };
      }
      item = ok[0];
    } else {
      const model = await c.query<{ id: number; name: string; serial_required: boolean }>(
        `SELECT id, name, serial_required FROM core.part_models WHERE jan_code = $1`,
        [code],
      );
      const m = model.rows[0];
      if (!m) return { ok: false, message: `「${code}」の部品は見つかりません。` };
      if (m.serial_required) return { ok: false, message: `${m.name} はシリアル番号のバーコードを読んでください。` };
      const r = await c.query<{ id: number }>(
        `SELECT id FROM core.part_items WHERE part_model_id = $1 AND status = 'in_stock' AND asset_class = 'parts_inventory'
          ORDER BY received_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [m.id],
      );
      if (!r.rows[0]) return { ok: false, message: `${m.name} の在庫がありません。` };
      item = { id: r.rows[0].id, name: m.name };
    }
    await c.query(`INSERT INTO core.part_sale_items (sale_id, part_item_id) VALUES ($1, $2)`, [saleId, item.id]);
    return { ok: true, message: `${item.name} を入れました。` };
  });
}

/** シリアルのない部品を、型番と数で入れる（古い在庫から） */
export async function addSaleItemsByModel(actorId: number, saleId: number, partModelId: number, rawQty: unknown): Promise<Result> {
  const qty = Number(typeof rawQty === "string" ? rawQty.normalize("NFKC") : rawQty);
  if (!Number.isInteger(qty) || qty < 1 || qty > 500) return { ok: false, message: "数を1〜500で入れてください。" };
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const err = await lockDraft(c, saleId);
    if (err) return { ok: false, message: err };
    const m = await c.query<{ name: string; serial_required: boolean }>(`SELECT name, serial_required FROM core.part_models WHERE id = $1`, [partModelId]);
    if (!m.rows[0]) return { ok: false, message: "型番を選んでください。" };
    if (m.rows[0].serial_required) return { ok: false, message: `${m.rows[0].name} はシリアルのある部品なので、1個ずつバーコードを読んでください。` };
    const r = await c.query<{ id: number }>(
      `SELECT id FROM core.part_items WHERE part_model_id = $1 AND status = 'in_stock' AND asset_class = 'parts_inventory'
        ORDER BY received_at, id LIMIT $2 FOR UPDATE SKIP LOCKED`,
      [partModelId, qty],
    );
    if (r.rows.length < qty) return { ok: false, message: `${m.rows[0].name} の在庫は ${r.rows.length}個です。` };
    for (const row of r.rows) {
      await c.query(`INSERT INTO core.part_sale_items (sale_id, part_item_id) VALUES ($1, $2)`, [saleId, row.id]);
    }
    return { ok: true, message: `${m.rows[0].name} を ${qty}個入れました。` };
  });
}

/** 下書きから部品を外す（在庫に戻る） */
export async function removeSaleItem(actorId: number, saleId: number, saleItemId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const err = await lockDraft(c, saleId);
    if (err) return { ok: false, message: err };
    const r = await c.query(`DELETE FROM core.part_sale_items WHERE id = $1 AND sale_id = $2`, [saleItemId, saleId]);
    if (r.rowCount !== 1) return { ok: false, message: "その部品はこの販売にありません。" };
    return { ok: true, message: "外しました（在庫に戻しました）。" };
  });
}

/** 下書きの振込手数料・メモを変える */
export async function updateDraftSale(actorId: number, saleId: number, input: { fee: unknown; memo: unknown }): Promise<Result> {
  const fee = parseFee(input.fee);
  if (!fee.ok) return fee;
  const memo = typeof input.memo === "string" ? input.memo.normalize("NFKC").trim() : "";
  if (memo.length > 200) return { ok: false, message: "メモは200文字までです。" };
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const err = await lockDraft(c, saleId);
    if (err) return { ok: false, message: err };
    await c.query(`UPDATE core.part_sales SET fee_amount = $2, memo = $3 WHERE id = $1`, [saleId, fee.value, memo]);
    return { ok: true, message: "変えました。" };
  });
}

/** 下書きを捨てる（部品は在庫に戻る） */
export async function discardDraftSale(actorId: number, saleId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const err = await lockDraft(c, saleId);
    if (err) return { ok: false, message: err };
    await c.query(`DELETE FROM core.part_sale_items WHERE sale_id = $1`, [saleId]);
    await c.query(`DELETE FROM core.part_sales WHERE id = $1`, [saleId]);
    return { ok: true, message: "下書きを捨てました（部品は在庫に戻しました）。" };
  });
}

/** 確定：部品1個ずつの値段（その時の原価）と合計を固める。輸入の原価がまだ決まっていない部品があれば確定しない */
export async function confirmPartSale(actorId: number, saleId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const err = await lockDraft(c, saleId);
    if (err) return { ok: false, message: err };
    const items = await c.query<SaleItemCost & { saleItemId: number; provisional: boolean; name: string }>(
      `SELECT s.id AS "saleItemId", i.id AS "partItemId", i.cost_excl_tax AS "costExclTax", i.alloc_cost AS "allocCost", pm.name,
              (p.kind = 'import' AND p.cost_confirmed_at IS NULL) AS provisional
         FROM core.part_sale_items s
         JOIN core.part_items i ON i.id = s.part_item_id
         JOIN core.part_models pm ON pm.id = i.part_model_id
         LEFT JOIN core.purchase_lines l ON l.id = i.purchase_line_id
         LEFT JOIN core.purchases p ON p.id = l.purchase_id
        WHERE s.sale_id = $1 AND s.returned_at IS NULL
        ORDER BY s.id`,
      [saleId],
    );
    if (items.rows.length === 0) return { ok: false, message: "部品が入っていません。" };
    const prov = items.rows.filter((r) => r.provisional);
    if (prov.length > 0) {
      return {
        ok: false,
        message: `輸入の原価がまだ確定していない部品があります（${[...new Set(prov.map((r) => r.name))].join("、")}）。輸入の買い付けで「原価を確定」してから確定してください。`,
      };
    }
    const sale = await c.query<{ fee_amount: number }>(`SELECT fee_amount FROM core.part_sales WHERE id = $1`, [saleId]);
    const t = saleTotals(items.rows, sale.rows[0].fee_amount);
    for (const [k, it] of t.items.entries()) {
      await c.query(`UPDATE core.part_sale_items SET price = $2, cost = $3 WHERE id = $1`, [items.rows[k].saleItemId, it.price, it.cost]);
    }
    await c.query(
      `UPDATE core.part_sales SET status = 'confirmed', confirmed_at = now(), subtotal = $2, tax = $3, total = $4 WHERE id = $1`,
      [saleId, t.subtotal, t.tax, t.total],
    );
    return { ok: true, message: `確定しました。請求額は ${t.total.toLocaleString("ja-JP")}円です。` };
  });
}

/** 確定した販売を取り消す（入金前だけ）。部品は在庫に戻る */
export async function cancelPartSale(actorId: number, saleId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query<{ status: string; paid_on: string | null }>(`SELECT status, paid_on FROM core.part_sales WHERE id = $1 FOR UPDATE`, [saleId]);
    const s = r.rows[0];
    if (!s) return { ok: false, message: "その販売はありません。" };
    if (s.status !== "confirmed") return { ok: false, message: "確定した販売だけを取り消せます（下書きは捨ててください）。" };
    if (s.paid_on) return { ok: false, message: "入金を確認した販売は取り消せません。先に入金の記録を外してください。" };
    await c.query(`UPDATE core.part_sale_items SET returned_at = now() WHERE sale_id = $1 AND returned_at IS NULL`, [saleId]);
    await c.query(`UPDATE core.part_sales SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, [saleId]);
    return { ok: true, message: "取り消しました（部品は在庫に戻しました）。" };
  });
}

/** 入金日を入れる（null で外す） */
export async function setPartSalePaid(actorId: number, saleId: number, paidOn: string | null, today: string): Promise<Result> {
  if (paidOn !== null && (!isDate(paidOn) || paidOn > today)) return { ok: false, message: "入金日を正しく入れてください。" };
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query(`UPDATE core.part_sales SET paid_on = $2 WHERE id = $1 AND status = 'confirmed'`, [saleId, paidOn]);
    if (r.rowCount !== 1) return { ok: false, message: "確定した販売だけに入金を記録できます。" };
    return { ok: true, message: paidOn ? "入金を記録しました。" : "入金の記録を外しました。" };
  });
}

export type PartSaleRow = {
  id: number;
  partner: string;
  soldOn: string;
  status: "draft" | "confirmed" | "cancelled";
  items: number;
  total: number | null;
  paidOn: string | null;
};

export async function listPartSales(limit = 100): Promise<PartSaleRow[]> {
  return query<PartSaleRow>(
    `SELECT s.id, p.name AS partner, s.sold_on AS "soldOn", s.status, s.total, s.paid_on AS "paidOn",
            (SELECT count(*) FROM core.part_sale_items i WHERE i.sale_id = s.id AND i.returned_at IS NULL)::int AS items
       FROM core.part_sales s JOIN core.suppliers p ON p.id = s.partner_id
      ORDER BY s.sold_on DESC, s.id DESC LIMIT $1`,
    [limit],
  );
}

export type PartSaleDetail = {
  id: number;
  partner: string;
  soldOn: string;
  status: "draft" | "confirmed" | "cancelled";
  fee: number;
  memo: string;
  subtotal: number | null;
  tax: number | null;
  total: number | null;
  confirmedAt: Date | null;
  paidOn: string | null;
  cancelledAt: Date | null;
  items: {
    id: number;
    partItemId: number;
    name: string;
    modelNo: string;
    serialNo: string | null;
    /** 確定前は今の原価、確定後は固めた値段 */
    price: number;
    returned: boolean;
  }[];
  /** 下書きのときの見込みの合計 */
  preview: { subtotal: number; tax: number; total: number } | null;
};

export async function getPartSale(id: number): Promise<PartSaleDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [s] = await query<Omit<PartSaleDetail, "items" | "preview">>(
    `SELECT s.id, p.name AS partner, s.sold_on AS "soldOn", s.status, s.fee_amount AS fee, s.memo, s.subtotal, s.tax, s.total,
            s.confirmed_at AS "confirmedAt", s.paid_on AS "paidOn", s.cancelled_at AS "cancelledAt"
       FROM core.part_sales s JOIN core.suppliers p ON p.id = s.partner_id WHERE s.id = $1`,
    [id],
  );
  if (!s) return null;
  const rows = await query<{
    id: number;
    partItemId: number;
    name: string;
    modelNo: string;
    serialNo: string | null;
    price: number | null;
    costExclTax: number;
    allocCost: number;
    returned: boolean;
  }>(
    `SELECT si.id, i.id AS "partItemId", pm.name, pm.model_no AS "modelNo", i.serial_no AS "serialNo", si.price,
            i.cost_excl_tax AS "costExclTax", i.alloc_cost AS "allocCost", si.returned_at IS NOT NULL AS returned
       FROM core.part_sale_items si
       JOIN core.part_items i ON i.id = si.part_item_id
       JOIN core.part_models pm ON pm.id = i.part_model_id
      WHERE si.sale_id = $1 ORDER BY si.id`,
    [id],
  );
  const preview = s.status === "draft" ? saleTotals(rows, s.fee) : null;
  return {
    ...s,
    items: rows.map((r, k) => ({
      id: r.id,
      partItemId: r.partItemId,
      name: r.name,
      modelNo: r.modelNo,
      serialNo: r.serialNo,
      price: r.price ?? preview?.items[k].price ?? 0,
      returned: r.returned,
    })),
    preview: preview ? { subtotal: preview.subtotal, tax: preview.tax, total: preview.total } : null,
  };
}

/** 型番と数で入れるときの選択肢：シリアルのない部品で、在庫があるもの */
export async function sellableModels(): Promise<{ id: number; name: string; modelNo: string; stock: number }[]> {
  return query(
    `SELECT pm.id, pm.name, pm.model_no AS "modelNo", count(*)::int AS stock
       FROM core.part_items i JOIN core.part_models pm ON pm.id = i.part_model_id
      WHERE i.status = 'in_stock' AND i.asset_class = 'parts_inventory' AND NOT pm.serial_required
      GROUP BY pm.id ORDER BY pm.name`,
  );
}

/** 月ごとの部品の販売（確定したもの。取り消しは入れない）。売上 = 小計（税抜）＋ 振込手数料、原価 = 部品の原価の合計 */
export async function partSaleMonths(months: string[]): Promise<PartSaleMonth[]> {
  if (months.length === 0) return [];
  return query<PartSaleMonth>(
    `SELECT to_char(s.sold_on, 'YYYY-MM') AS month,
            (s.subtotal + s.fee_amount)::bigint AS revenue,
            coalesce((SELECT sum(i.cost) FROM core.part_sale_items i WHERE i.sale_id = s.id AND i.returned_at IS NULL), 0)::bigint AS cost
       FROM core.part_sales s
      WHERE s.status = 'confirmed' AND to_char(s.sold_on, 'YYYY-MM') = ANY($1::text[])`,
    [months],
  );
}
