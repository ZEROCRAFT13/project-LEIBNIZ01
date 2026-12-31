import "server-only";
import { normalizeCode } from "@/lib/codes";
import { query, withActor, type Actor } from "@/lib/db";
import { parseAmount, parseText } from "@/lib/repair-calc";

// メーカー保証（RMA）の申請と結果（仕様書 F3）。部品を送る・連絡するのは人で、ここは記録だけ。
//   ・交換品は、送った部品の原価を引き継いで在庫に入る（在庫の評価額は変わらない）
//   ・同じシリアルで戻ってきたら（直して返された）、元の部品をそのまま在庫に戻す
//   ・返金・断られたときは、送った部品を在庫の評価から外す。返金の会計の記録は、ここではしない

type User = Extract<Actor, { kind: "user" }>;
type R = { ok: boolean; message: string };
const no = (message: string): R => ({ ok: false, message });
const STALE = no("状態が変わっています。画面を読み直してください。");

export type RmaRow = {
  itemId: number;
  caseId: number | null;
  name: string;
  modelNo: string;
  serialNo: string | null;
  /** 送った部品の原価（税抜の本体 ＋ 振り分けた諸費用） */
  cost: number;
  supplierId: number | null;
  supplier: string | null;
  rmaNo: string | null;
  reason: string | null;
  status: string | null;
  sentAt: Date | null;
  resolvedAt: Date | null;
  refundAmount: number | null;
  replacementSerial: string | null;
  mgmtNo: string | null;
};

const SELECT = `SELECT p.id AS "itemId", r.id AS "caseId", pm.name, pm.model_no AS "modelNo", p.serial_no AS "serialNo", (p.cost_excl_tax + p.alloc_cost)::float8 AS cost,
        coalesce(r.supplier_id, pur.supplier_id) AS "supplierId", s.name AS supplier, r.rma_no AS "rmaNo", coalesce(r.reason, last.reason) AS reason, r.status, r.sent_at AS "sentAt", r.resolved_at AS "resolvedAt",
        r.refund_amount::float8 AS "refundAmount", np.serial_no AS "replacementSerial", last.mgmt_no AS "mgmtNo"
   FROM core.part_items p JOIN core.part_models pm ON pm.id = p.part_model_id
   LEFT JOIN core.purchase_lines pl ON pl.id = p.purchase_line_id LEFT JOIN core.purchases pur ON pur.id = pl.purchase_id
   LEFT JOIN LATERAL (SELECT u.mgmt_no, up.remove_reason AS reason FROM core.unit_parts up JOIN core.units u ON u.id = up.unit_id WHERE up.part_item_id = p.id AND up.removed_at IS NOT NULL ORDER BY up.removed_at DESC LIMIT 1) last ON true`;

/** 結果を待っている部品（RMA中のもの。まだ送っていなければ caseId は null） */
export async function listRmaOpen(): Promise<RmaRow[]> {
  return query<RmaRow>(
    `${SELECT} LEFT JOIN core.rma_cases r ON r.part_item_id = p.id AND r.status IN ('preparing', 'sent') LEFT JOIN core.part_items np ON false
       LEFT JOIN core.suppliers s ON s.id = coalesce(r.supplier_id, pur.supplier_id) WHERE p.status = 'in_rma' ORDER BY r.sent_at NULLS FIRST, p.id`,
  );
}

export async function listRmaClosed(): Promise<RmaRow[]> {
  return query<RmaRow>(
    `${SELECT} JOIN core.rma_cases r ON r.part_item_id = p.id AND r.status IN ('replaced', 'refunded', 'rejected') LEFT JOIN core.part_items np ON np.id = r.replacement_part_item_id
       JOIN core.suppliers s ON s.id = r.supplier_id ORDER BY r.resolved_at DESC NULLS LAST, r.id DESC LIMIT 30`,
  );
}

export async function rmaSuppliers(): Promise<{ id: number; name: string }[]> {
  return query(`SELECT id, name FROM core.suppliers ORDER BY name`);
}

/** 代理店・メーカーに送ったことを記録する。もう送ってあれば、受付番号と理由を直す */
export async function sendRma(actor: User, itemId: number, i: { supplierId: unknown; rmaNo: unknown; reason: unknown }): Promise<R> {
  const reason = parseText(i.reason, 300);
  const rmaNo = parseText(i.rmaNo, 60);
  const supplierId = Number(i.supplierId);
  if (!reason) return no("故障の様子を、300文字までで書いてください。");
  if (typeof i.rmaNo === "string" && i.rmaNo.trim() !== "" && !rmaNo) return no("受付番号は、60文字までで入れてください。");
  return withActor(actor, async (c) => {
    const p = await c.query(`SELECT 1 FROM core.part_items WHERE id = $1 AND status = 'in_rma' FOR UPDATE`, [itemId]);
    if (!p.rowCount) return STALE;
    if (!Number.isSafeInteger(supplierId) || !(await c.query(`SELECT 1 FROM core.suppliers WHERE id = $1`, [supplierId])).rowCount) return no("送り先を選んでください。");
    const u = await c.query(
      `UPDATE core.rma_cases SET supplier_id = $2, rma_no = $3, reason = $4, status = 'sent', sent_at = coalesce(sent_at, now()) WHERE part_item_id = $1 AND status IN ('preparing', 'sent')`,
      [itemId, supplierId, rmaNo, reason],
    );
    if (u.rowCount) return { ok: true, message: "記録を直しました。" };
    await c.query(
      `INSERT INTO core.rma_cases (part_item_id, supplier_id, repair_ticket_id, rma_no, reason, status, sent_at)
       VALUES ($1, $2, (SELECT removed_in_repair FROM core.unit_parts WHERE part_item_id = $1 AND removed_in_repair IS NOT NULL ORDER BY removed_at DESC LIMIT 1), $3, $4, 'sent', now())`,
      [itemId, supplierId, rmaNo, reason],
    );
    return { ok: true, message: "送ったことを記録しました。" };
  });
}

/** 結果を記録する。交換品は、送った部品と同じ型番として在庫に入れる */
export async function resolveRma(actor: User, caseId: number, result: unknown, i: { serial?: unknown; amount?: unknown; note?: unknown }): Promise<R> {
  const note = parseText(i.note, 500);
  return withActor(actor, async (c): Promise<R> => {
    const [r] = (
      await c.query<{ itemId: number; model: number; serial: string | null; serialRequired: boolean; cost: number; name: string }>(
        `SELECT p.id AS "itemId", p.part_model_id AS model, p.serial_no AS serial, pm.serial_required AS "serialRequired", (p.cost_excl_tax + p.alloc_cost)::float8 AS cost, pm.name
           FROM core.rma_cases r JOIN core.part_items p ON p.id = r.part_item_id JOIN core.part_models pm ON pm.id = p.part_model_id
          WHERE r.id = $1 AND r.status = 'sent' AND p.status = 'in_rma' FOR UPDATE OF r, p`,
        [caseId],
      )
    ).rows;
    if (!r) return STALE;
    const close = (status: string, replacement: number | null, refund: number | null) =>
      c.query(`UPDATE core.rma_cases SET status = $2, resolved_at = now(), replacement_part_item_id = $3, refund_amount = $4, result_note = $5 WHERE id = $1`, [caseId, status, replacement, refund, note]);
    const leave = () => c.query(`UPDATE core.part_items SET status = 'scrapped' WHERE id = $1`, [r.itemId]);
    if (result === "refunded") {
      const amount = parseAmount(i.amount);
      if (!amount) return no("返金の金額を、1円以上の整数で入れてください。");
      await close("refunded", null, amount);
      await leave();
      return { ok: true, message: "返金を記録しました。" };
    }
    if (result === "rejected") {
      if (!note) return no("断られた理由を書いてください。");
      await close("rejected", null, null);
      await leave();
      return { ok: true, message: "断られたことを記録し、部品を廃棄にしました。" };
    }
    if (result !== "replaced") return no("結果を選んでください。");
    const serial = normalizeCode(String(i.serial ?? "")) || null;
    if (!serial && r.serialRequired) return no("届いた部品のシリアルを読んでください。");
    if (serial && r.serial && serial === normalizeCode(r.serial)) {
      await c.query(`UPDATE core.part_items SET status = 'in_stock' WHERE id = $1`, [r.itemId]);
      await close("replaced", r.itemId, null);
      return { ok: true, message: "同じシリアルなので、直って戻ったものとして在庫に戻しました。" };
    }
    if (serial && (await c.query(`SELECT 1 FROM core.part_items WHERE part_model_id = $1 AND upper(serial_no) = $2`, [r.model, serial])).rowCount) return no("このシリアルの部品は、もう登録されています。");
    const [n] = (
      await c.query<{ id: number }>(`INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, cost_tax, notes) VALUES ($1, $2, $3, 0, $4) RETURNING id`, [
        r.model,
        serial,
        r.cost,
        `RMA の交換品（元のシリアル ${r.serial ?? "なし"}）`,
      ])
    ).rows;
    await leave();
    await close("replaced", n.id, null);
    return { ok: true, message: `${r.name} の交換品を在庫に入れました。` };
  });
}
