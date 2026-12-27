import "server-only";
import type { PoolClient } from "pg";
import { query, withActor } from "@/lib/db";
import {
  allocateImportCosts,
  COST_KINDS,
  costKindLabel,
  parseCostAmount,
  parseDuty,
  type Basis,
  type CostKind,
  type ImportGoodsLine,
} from "@/lib/import-calc";
import { isDate, MAX_LINES, MAX_QTY, MAX_UNIT_PRICE } from "@/lib/purchase-calc";

// 輸入の買い付けと、代行業者への前払い（仕様書 F7）。振り分けの決め方は import-calc、ここは DB との出し入れ。
//   買い付けは purchases（kind = 'import'、支払いは前払い）。商品の行は税なしの円の単価、諸費用は cost_kind 付きの行。
//   「原価を確定」で振り分けを書き込み、入荷済みの部品への当て直しは DB がする（0034）。

type Result = { ok: true; message: string } | { ok: false; message: string };
const actor = (id: number) => ({ kind: "user" as const, userId: id });

export type AgentBalance = { id: number; name: string; prepaid: number; used: number; balance: number };

/** 輸入代行ごとの前払いの残高（前払いの合計 − 前払いで払った買い付けの合計。取消は除く） */
export async function agentBalances(): Promise<AgentBalance[]> {
  return query<AgentBalance>(
    `SELECT s.id, s.name,
            coalesce((SELECT sum(amount) FROM core.agent_prepayments a WHERE a.supplier_id = s.id), 0)::bigint AS prepaid,
            coalesce((SELECT sum(total_amount) FROM core.purchases p
                       WHERE p.supplier_id = s.id AND p.payment_method = 'prepaid' AND p.status <> 'cancelled'), 0)::bigint AS used,
            (coalesce((SELECT sum(amount) FROM core.agent_prepayments a WHERE a.supplier_id = s.id), 0)
             - coalesce((SELECT sum(total_amount) FROM core.purchases p
                          WHERE p.supplier_id = s.id AND p.payment_method = 'prepaid' AND p.status <> 'cancelled'), 0))::bigint AS balance
       FROM core.suppliers s WHERE s.kind = 'import_agent' ORDER BY s.name, s.id`,
  );
}

export type PrepaymentRow = { id: number; agent: string; paidOn: string; amount: number; note: string | null };

export async function listPrepayments(limit = 50): Promise<PrepaymentRow[]> {
  return query<PrepaymentRow>(
    `SELECT a.id, s.name AS agent, a.paid_on AS "paidOn", a.amount, a.note
       FROM core.agent_prepayments a JOIN core.suppliers s ON s.id = a.supplier_id
      ORDER BY a.paid_on DESC, a.id DESC LIMIT $1`,
    [limit],
  );
}

/** 代行業者に前払いした（振り込んだ）ことを記録する */
export async function addPrepayment(actorId: number, raw: { supplierId: string; paidOn: string; amount: string; note: string }, today: string): Promise<Result> {
  const supplierId = Number(raw.supplierId);
  const paidOn = raw.paidOn.normalize("NFKC").trim();
  if (!isDate(paidOn) || paidOn > today) return { ok: false, message: "振り込んだ日を正しく入れてください（未来は入れられません）。" };
  const amount = parseCostAmount(raw.amount);
  if (!amount.ok) return amount;
  const note = raw.note.normalize("NFC").trim().slice(0, 200) || null;
  return withActor(actor(actorId), async (c) => {
    const s = await c.query<{ name: string }>(`SELECT name FROM core.suppliers WHERE id = $1 AND kind = 'import_agent'`, [supplierId]);
    if (!s.rows[0]) return { ok: false, message: "輸入代行の仕入先を選んでください（仕入先の種類を「輸入代行」に）。" };
    await c.query(`INSERT INTO core.agent_prepayments (supplier_id, paid_on, amount, note, created_by) VALUES ($1, $2, $3, $4, $5)`, [
      supplierId,
      paidOn,
      amount.value,
      note,
      actorId,
    ]);
    return { ok: true, message: `${s.rows[0].name} への前払い ${amount.value.toLocaleString("ja-JP")}円 を記録しました。` };
  });
}

export type ImportLineInput = { partModelId: number; qty: number; unitPrice: number };

/** 買い付けの入力：代行業者・注文番号・日付・商品の行（型番・数・円の単価。輸入の商品代に消費税はない） */
export function parseImportInput(
  raw: { supplierId: unknown; orderNo: unknown; orderedOn: unknown; lines: unknown },
  today: string,
): { ok: true; value: { supplierId: number; orderNo: string | null; orderedOn: string; lines: ImportLineInput[] } } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const n = (v: unknown) => {
    const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.normalize("NFKC").replace(/[,\s円¥]/g, "") : "";
    return /^\d+$/.test(s) ? Number(s) : null;
  };
  const supplierId = n(raw.supplierId);
  if (!supplierId) errors.push("代行業者を選んでください。");
  const orderNo = typeof raw.orderNo === "string" ? raw.orderNo.normalize("NFKC").trim() : "";
  if (orderNo.length > 60) errors.push("注文番号が長すぎます（60文字まで）。");
  const orderedOn = typeof raw.orderedOn === "string" ? raw.orderedOn : "";
  if (!isDate(orderedOn)) errors.push("買い付けの日を正しく入れてください。");
  else if (orderedOn > today) errors.push("買い付けの日が未来になっています。");
  const rows = Array.isArray(raw.lines) ? raw.lines : [];
  if (rows.length === 0) errors.push("商品を1行以上入れてください。");
  if (rows.length > MAX_LINES) errors.push(`商品は${MAX_LINES}行までです。`);
  const lines: ImportLineInput[] = [];
  rows.slice(0, MAX_LINES).forEach((r: unknown, i) => {
    const row = (r ?? {}) as Record<string, unknown>;
    const partModelId = n(row.partModelId);
    const qty = n(row.qty);
    const unitPrice = n(row.unitPrice);
    if (!partModelId) errors.push(`${i + 1}行目：部品を選んでください。`);
    if (!qty || qty > MAX_QTY) errors.push(`${i + 1}行目：数量は1〜${MAX_QTY}にしてください。`);
    if (unitPrice === null || unitPrice > MAX_UNIT_PRICE) errors.push(`${i + 1}行目：単価（円）を入れてください。`);
    lines.push({ partModelId: partModelId ?? 0, qty: qty ?? 0, unitPrice: unitPrice ?? 0 });
  });
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { supplierId: supplierId!, orderNo: orderNo || null, orderedOn, lines } };
}

/** 合計（前払いから使う額）＝ 商品代 ＋ 諸費用（輸入消費税も含む）。消費税の欄は輸入消費税 */
async function refreshTotals(c: PoolClient, purchaseId: number) {
  await c.query(
    `UPDATE core.purchases p
        SET total_amount = t.total, tax_amount = t.vat
       FROM (SELECT coalesce(sum(qty * unit_price), 0) AS total,
                    coalesce(sum(qty * unit_price) FILTER (WHERE cost_kind = 'import_vat'), 0) AS vat
               FROM core.purchase_lines WHERE purchase_id = $1) t
      WHERE p.id = $1`,
    [purchaseId],
  );
}

/** 買い付けを1つ書き込む（確かめるのは呼ぶ側。呼ぶ側のトランザクションの中で） */
export async function insertImportPurchase(
  c: PoolClient,
  p: {
    supplierId: number;
    orderNo: string | null;
    orderedOn: string;
    lines: (ImportLineInput & { description: string })[];
    costs: { kind: CostKind; note: string; amount: number }[];
  },
): Promise<number> {
  const r = await c.query<{ id: number }>(
    `INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method, kind, paid_on, paid_source)
     VALUES ($1, $2, $3, 0, 0, 'prepaid', 'import', $3, 'at_order') RETURNING id`,
    [p.supplierId, p.orderNo, p.orderedOn],
  );
  const id = r.rows[0].id;
  for (const l of p.lines) {
    await c.query(`INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax) VALUES ($1, $2, $3, $4, $5, 0)`, [
      id,
      l.partModelId,
      l.description,
      l.qty,
      l.unitPrice,
    ]);
  }
  for (const x of p.costs) await insertCost(c, id, x.kind, x.note, x.amount);
  await refreshTotals(c, id);
  return id;
}

async function insertCost(c: PoolClient, purchaseId: number, kind: CostKind, note: string, amount: number) {
  await c.query(
    `INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, cost_kind) VALUES ($1, NULL, $2, 1, $3, 0, $4)`,
    [purchaseId, note ? `${costKindLabel[kind]}（${note}）` : costKindLabel[kind], amount, kind],
  );
}

/** 買い付けを登録する（諸費用はあとから足す）。登録した仕入れの番号を返す */
export async function createImportPurchase(
  actorId: number,
  input: { supplierId: number; orderNo: string | null; orderedOn: string; lines: ImportLineInput[] },
): Promise<{ ok: true; id: number } | { ok: false; message: string }> {
  return withActor(actor(actorId), async (c) => {
    const s = await c.query(`SELECT 1 FROM core.suppliers WHERE id = $1 AND kind = 'import_agent'`, [input.supplierId]);
    if (s.rowCount !== 1) return { ok: false, message: "輸入代行の仕入先を選んでください。" };
    const models = await c.query<{ id: number; name: string }>(`SELECT id, name FROM core.part_models WHERE active AND id = ANY($1)`, [
      input.lines.map((l) => l.partModelId),
    ]);
    const name = new Map(models.rows.map((m) => [m.id, m.name]));
    const missing = input.lines.findIndex((l) => !name.has(l.partModelId));
    if (missing >= 0) return { ok: false, message: `${missing + 1}行目：その部品は選べません。` };
    if (input.orderNo) {
      const dup = await c.query(`SELECT 1 FROM core.purchases WHERE supplier_id = $1 AND supplier_order_no = $2`, [input.supplierId, input.orderNo]);
      if (dup.rowCount) return { ok: false, message: "この代行業者の同じ注文番号は、もう登録されています。" };
    }
    const id = await insertImportPurchase(c, { ...input, lines: input.lines.map((l) => ({ ...l, description: name.get(l.partModelId)! })), costs: [] });
    return { ok: true, id };
  });
}

async function lockOpenImport(c: PoolClient, purchaseId: number): Promise<string | null> {
  const p = await c.query<{ kind: string; confirmed: boolean; status: string }>(
    `SELECT kind, cost_confirmed_at IS NOT NULL AS confirmed, status FROM core.purchases WHERE id = $1 FOR UPDATE`,
    [purchaseId],
  );
  const row = p.rows[0];
  if (!row || row.kind !== "import") return "その買い付けはありません。";
  if (row.status === "cancelled") return "取り消した買い付けは変えられません。";
  if (row.confirmed) return "原価を確定した買い付けは変えられません。";
  return null;
}

/** 諸費用を足す（請求が来るたびに） */
export async function addImportCost(actorId: number, purchaseId: number, kind: string, rawAmount: string, rawNote: string): Promise<Result> {
  const k = COST_KINDS.find((x) => x === kind);
  if (!k) return { ok: false, message: "諸費用の種類を選んでください。" };
  const amount = parseCostAmount(rawAmount);
  if (!amount.ok) return amount;
  const note = rawNote.normalize("NFC").trim().slice(0, 60);
  return withActor(actor(actorId), async (c) => {
    const err = await lockOpenImport(c, purchaseId);
    if (err) return { ok: false, message: err };
    await insertCost(c, purchaseId, k, note, amount.value);
    await refreshTotals(c, purchaseId);
    return { ok: true, message: `${costKindLabel[k]} ${amount.value.toLocaleString("ja-JP")}円 を足しました。` };
  });
}

/** 間違えて足した諸費用を消す */
export async function removeImportCost(actorId: number, lineId: number): Promise<Result> {
  return withActor(actor(actorId), async (c) => {
    const l = await c.query<{ purchase_id: number }>(
      `SELECT purchase_id FROM core.purchase_lines WHERE id = $1 AND part_model_id IS NULL AND cost_kind IS NOT NULL`,
      [lineId],
    );
    if (!l.rows[0]) return { ok: false, message: "その諸費用はありません。" };
    const err = await lockOpenImport(c, l.rows[0].purchase_id);
    if (err) return { ok: false, message: err };
    await c.query(`DELETE FROM core.purchase_lines WHERE id = $1`, [lineId]);
    await refreshTotals(c, l.rows[0].purchase_id);
    return { ok: true, message: "諸費用を消しました。" };
  });
}

/** 書類にある品目ごとの関税（商品の行ごと。空で消す） */
export async function setLineDuty(actorId: number, lineId: number, raw: string): Promise<Result> {
  const duty = parseDuty(raw);
  if (!duty.ok) return duty;
  return withActor(actor(actorId), async (c) => {
    const l = await c.query<{ purchase_id: number }>(`SELECT purchase_id FROM core.purchase_lines WHERE id = $1 AND part_model_id IS NOT NULL`, [lineId]);
    if (!l.rows[0]) return { ok: false, message: "その商品の行はありません。" };
    const err = await lockOpenImport(c, l.rows[0].purchase_id);
    if (err) return { ok: false, message: err };
    await c.query(`UPDATE core.purchase_lines SET duty_amount = $2 WHERE id = $1`, [lineId, duty.value]);
    return { ok: true, message: duty.value === null ? "関税の額を消しました。" : "関税の額を保存しました。" };
  });
}

export type ImportPlan = {
  confirmedAt: Date | null;
  costs: { id: number; kind: CostKind; description: string; amount: number; basis: Basis }[];
  /** unitCost：1個の原価の目安（単価 ＋ 振り分け ÷ 届く数。円未満切り捨て） */
  goods: { id: number; name: string; qty: number; closedQty: number; goods: number; duty: number | null; alloc: number; unitCost: number }[];
  costTotal: number;
  importVat: number;
};

async function loadPlanRows(c: PoolClient | null, purchaseId: number) {
  const sql = `SELECT l.id, l.part_model_id AS "partModelId", l.description, l.qty, l.closed_qty AS "closedQty", l.unit_price AS "unitPrice",
                      l.cost_kind AS "costKind", l.duty_amount AS duty, l.alloc_excl_tax AS alloc,
                      m.name, m.box_volume_ml AS "volumeMl", m.box_weight_g AS "weightG"
                 FROM core.purchase_lines l LEFT JOIN core.part_models m ON m.id = l.part_model_id
                WHERE l.purchase_id = $1 ORDER BY l.id`;
  type Row = {
    id: number;
    partModelId: number | null;
    description: string;
    qty: number;
    closedQty: number;
    unitPrice: number;
    costKind: CostKind | null;
    duty: number | null;
    alloc: number;
    name: string | null;
    volumeMl: number | null;
    weightG: number | null;
  };
  return c ? (await c.query<Row>(sql, [purchaseId])).rows : query<Row>(sql, [purchaseId]);
}

/** 振り分けの見込み（確定前）または確定した結果 */
export async function getImportPlan(purchaseId: number): Promise<ImportPlan | null> {
  const [p] = await query<{ kind: string; confirmedAt: Date | null }>(
    `SELECT kind, cost_confirmed_at AS "confirmedAt" FROM core.purchases WHERE id = $1`,
    [purchaseId],
  );
  if (!p || p.kind !== "import") return null;
  const rows = await loadPlanRows(null, purchaseId);
  const goodsRows = rows.filter((r) => r.partModelId !== null);
  const costRows = rows.filter((r) => r.costKind !== null);
  const lines: ImportGoodsLine[] = goodsRows.map((r) => ({
    qty: r.qty,
    goods: r.qty * r.unitPrice,
    volumeMl: r.volumeMl,
    weightG: r.weightG,
    duty: r.duty,
  }));
  const plan = allocateImportCosts(lines, costRows.map((r) => ({ kind: r.costKind!, amount: r.qty * r.unitPrice })));
  return {
    confirmedAt: p.confirmedAt,
    costs: costRows.map((r, i) => ({ id: r.id, kind: r.costKind!, description: r.description, amount: r.qty * r.unitPrice, basis: plan.bases[i].basis })),
    goods: goodsRows.map((r, i) => {
      const alloc = p.confirmedAt ? r.alloc : plan.perLine[i];
      const n = Math.max(r.qty - r.closedQty, 1);
      return { id: r.id, name: r.name ?? r.description, qty: r.qty, closedQty: r.closedQty, goods: r.qty * r.unitPrice, duty: r.duty, alloc, unitCost: r.unitPrice + Math.floor(alloc / n) };
    }),
    costTotal: plan.total,
    importVat: costRows.filter((r) => r.costKind === "import_vat").reduce((a, r) => a + r.qty * r.unitPrice, 0),
  };
}

/** 原価を確定する：輸入消費税以外の諸費用を商品の行に振り分けて書き込む。入荷済みの部品への当て直しは DB がする */
export async function confirmImportCost(actorId: number, purchaseId: number): Promise<Result> {
  return withActor(actor(actorId), async (c) => {
    const err = await lockOpenImport(c, purchaseId);
    if (err) return { ok: false, message: err };
    const rows = await loadPlanRows(c, purchaseId);
    const goodsRows = rows.filter((r) => r.partModelId !== null);
    const costRows = rows.filter((r) => r.costKind !== null);
    if (costRows.length === 0) return { ok: false, message: "諸費用がまだ1つもありません。請求がそろってから確定してください。" };
    const plan = allocateImportCosts(
      goodsRows.map((r) => ({ qty: r.qty, goods: r.qty * r.unitPrice, volumeMl: r.volumeMl, weightG: r.weightG, duty: r.duty })),
      costRows.map((r) => ({ kind: r.costKind!, amount: r.qty * r.unitPrice })),
    );
    await c.query(`UPDATE core.purchases SET cost_confirmed_at = now() WHERE id = $1`, [purchaseId]);
    for (const [i, r] of goodsRows.entries()) {
      await c.query(`UPDATE core.purchase_lines SET alloc_excl_tax = $2 WHERE id = $1`, [r.id, plan.perLine[i]]);
    }
    return { ok: true, message: `原価を確定しました（諸費用 ${plan.total.toLocaleString("ja-JP")}円 を商品に振り分け。輸入消費税は原価に入れていません）。` };
  });
}

export type ImportRow = { id: number; agent: string; orderNo: string | null; orderedOn: string; total: number; status: string; confirmed: boolean };

export async function listImports(limit = 50): Promise<ImportRow[]> {
  return query<ImportRow>(
    `SELECT p.id, s.name AS agent, p.supplier_order_no AS "orderNo", p.ordered_on AS "orderedOn", p.total_amount AS total, p.status,
            p.cost_confirmed_at IS NOT NULL AS confirmed
       FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id
      WHERE p.kind = 'import' ORDER BY p.ordered_on DESC, p.id DESC LIMIT $1`,
    [limit],
  );
}

export async function listAgents(): Promise<{ id: number; name: string }[]> {
  return query(`SELECT id, name FROM core.suppliers WHERE kind = 'import_agent' ORDER BY name, id`);
}
