import "server-only";
import type { PoolClient } from "pg";
import { findPartItem, ScanRefused } from "@/lib/assembly";
import { normalizeCode } from "@/lib/codes";
import { query, withActor, type Actor } from "@/lib/db";
import { dbRefusal } from "@/lib/db-refusal";
import { label, slotLabel } from "@/lib/labels";
import { parseText } from "@/lib/repair-calc";

// 修理で交換した部品の記録（仕様書 F3・F4）。修理中のあいだだけ記録できる。
//   ・付ける部品は在庫から出る。外した部品は、メーカー保証に出す（RMA中）か廃棄にし、新品の在庫には戻さない
//   ・売ったときの原価は変えない（core.v_unit_sale_parts）。交換した部品の原価は、修理の画面に別に出す

type User = Extract<Actor, { kind: "user" }>;
type R = { ok: boolean; message: string };
export type Disposal = "in_rma" | "scrapped";
const NOT_REPAIRING = "部品を交換できるのは、修理中のあいだだけです。画面を読み直してください。";

export type RepairPart = { unitPartId: number; slot: string; name: string; modelNo: string; serialNo: string | null };
/** 元に戻せるのは、その枠でいちばん新しい交換だけ（undoable） */
export type RepairSwap = { installedId: number; slot: string; removed: string; removedStatus: string; installed: string; cost: number; reason: string; undoable: boolean };

const PART = `pm.name || coalesce('（' || p.serial_no || '）', '')`;

/** いま付いている部品 */
export async function repairParts(ticketIds: number[]): Promise<(RepairPart & { ticketId: number })[]> {
  return query(
    `SELECT t.id AS "ticketId", up.id AS "unitPartId", up.slot, pm.name, pm.model_no AS "modelNo", p.serial_no AS "serialNo"
       FROM core.repair_tickets t JOIN core.unit_parts up ON up.unit_id = t.unit_id AND up.removed_at IS NULL
       JOIN core.part_items p ON p.id = up.part_item_id JOIN core.part_models pm ON pm.id = p.part_model_id
      WHERE t.id = ANY($1) ORDER BY up.slot, up.id`,
    [ticketIds],
  );
}

/** 交換の記録（取り消したものは除く）。cost は付けた部品の原価（税抜の本体 ＋ 振り分けた諸費用） */
export async function repairSwaps(ticketIds: number[]): Promise<(RepairSwap & { ticketId: number })[]> {
  return query(
    `SELECT x.ticket_id AS "ticketId", x.installed_id AS "installedId", up.slot, x.reason, up.removed_at IS NULL AS undoable,
            (SELECT ${PART} FROM core.unit_parts o JOIN core.part_items p ON p.id = o.part_item_id JOIN core.part_models pm ON pm.id = p.part_model_id WHERE o.id = x.removed_id) AS removed,
            (SELECT p.status FROM core.unit_parts o JOIN core.part_items p ON p.id = o.part_item_id WHERE o.id = x.removed_id) AS "removedStatus",
            ${PART} AS installed, (p.cost_excl_tax + p.alloc_cost)::float8 AS cost
       FROM core.repair_swaps x JOIN core.unit_parts up ON up.id = x.installed_id
       JOIN core.part_items p ON p.id = up.part_item_id JOIN core.part_models pm ON pm.id = p.part_model_id
      WHERE x.ticket_id = ANY($1) AND x.undone_at IS NULL ORDER BY x.id`,
    [ticketIds],
  );
}

/** 修理中の修理だけを押さえる */
async function lockRepairing(c: PoolClient, ticketId: number): Promise<number> {
  const [t] = (await c.query<{ unitId: number; status: string }>(`SELECT unit_id AS "unitId", status FROM core.repair_tickets WHERE id = $1 FOR UPDATE`, [ticketId])).rows;
  if (t?.status !== "repairing") throw new ScanRefused(NOT_REPAIRING);
  return t.unitId;
}

async function guarded(actor: User, fn: (c: PoolClient) => Promise<string>): Promise<R> {
  try {
    return { ok: true, message: await withActor(actor, fn) };
  } catch (error) {
    const message = error instanceof ScanRefused ? error.message : dbRefusal(error);
    if (message) return { ok: false, message };
    throw error;
  }
}

/** 部品を1つ交換する。code は、付ける部品のシリアル（シリアルのない部品は JAN コード） */
export async function swapPart(actor: User, ticketId: number, i: { unitPartId: unknown; code: unknown; reason: unknown; disposal: unknown }): Promise<R> {
  const reason = parseText(i.reason, 200);
  if (!reason) return { ok: false, message: "交換した理由を、200文字までで書いてください。" };
  if (i.disposal !== "in_rma" && i.disposal !== "scrapped") return { ok: false, message: "外した部品をどうするかを選んでください。" };
  const code = normalizeCode(String(i.code ?? ""));
  if (!code) return { ok: false, message: "付ける部品のバーコードを読んでください。" };
  return guarded(actor, async (c) => {
    const unitId = await lockRepairing(c, ticketId);
    const [old] = (
      await c.query<{ id: number; slot: string; itemId: number; category: string }>(
        `SELECT up.id, up.slot, up.part_item_id AS "itemId", pm.category FROM core.unit_parts up JOIN core.part_items p ON p.id = up.part_item_id JOIN core.part_models pm ON pm.id = p.part_model_id
          WHERE up.id = $1 AND up.unit_id = $2 AND up.removed_at IS NULL FOR UPDATE OF up, p`,
        [Number(i.unitPartId) || 0, unitId],
      )
    ).rows;
    if (!old) throw new ScanRefused("外す部品を選び直してください。");
    const item = await findPartItem(c, code);
    if (item.category !== old.category) throw new ScanRefused(`${item.name} は、外す部品と種類がちがいます。`);
    // 先に行き先を決めてから外す（外したときに在庫へ戻さない）
    await c.query(`UPDATE core.part_items SET status = $2 WHERE id = $1`, [old.itemId, i.disposal]);
    await c.query(`UPDATE core.unit_parts SET removed_at = now(), removed_by = $2, remove_reason = $3, removed_in_repair = $4 WHERE id = $1`, [old.id, actor.userId, `修理で交換：${reason}`, ticketId]);
    const [added] = (
      await c.query<{ id: number }>(
        `INSERT INTO core.unit_parts (unit_id, slot, part_item_id, installed_by, override_reason, installed_in_repair) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [unitId, old.slot, item.id, actor.userId, `修理で交換：${reason}`, ticketId],
      )
    ).rows;
    await c.query(`INSERT INTO core.repair_swaps (ticket_id, removed_id, installed_id, reason) VALUES ($1, $2, $3, $4)`, [ticketId, old.id, added.id, reason]);
    return `${label(slotLabel, old.slot)}を ${item.name} に交換しました。`;
  });
}

/** 交換の記録を取り消して、元の部品に戻す（読み間違い・原因がちがったとき）。付けた部品は在庫に戻る */
export async function undoSwap(actor: User, ticketId: number, installedId: number): Promise<R> {
  return guarded(actor, async (c) => {
    const unitId = await lockRepairing(c, ticketId);
    const [s] = (
      await c.query<{ id: number; slot: string; itemId: number; itemStatus: string }>(
        `SELECT x.id, up.slot, o.part_item_id AS "itemId", p.status AS "itemStatus" FROM core.repair_swaps x JOIN core.unit_parts up ON up.id = x.installed_id
           JOIN core.unit_parts o ON o.id = x.removed_id JOIN core.part_items p ON p.id = o.part_item_id
          WHERE x.ticket_id = $1 AND x.installed_id = $2 AND x.undone_at IS NULL AND up.removed_at IS NULL FOR UPDATE OF x, up, p`,
        [ticketId, installedId],
      )
    ).rows;
    if (!s || !["in_rma", "scrapped"].includes(s.itemStatus)) throw new ScanRefused("この交換は取り消せません。画面を読み直してください。");
    if ((await c.query(`SELECT 1 FROM core.rma_cases r JOIN core.repair_swaps x ON x.id = $2 WHERE r.part_item_id = $1 AND r.sent_at >= x.created_at`, [s.itemId, s.id])).rowCount) {
      throw new ScanRefused("外した部品は、もうメーカー保証に送ってあるので、取り消せません。");
    }
    await c.query(`UPDATE core.unit_parts SET removed_at = now(), removed_by = $2, remove_reason = '修理中の交換の取り消し', removed_in_repair = $3 WHERE id = $1`, [installedId, actor.userId, ticketId]);
    const [back] = (
      await c.query<{ id: number }>(
        `INSERT INTO core.unit_parts (unit_id, slot, part_item_id, installed_by, override_reason, installed_in_repair) VALUES ($1, $2, $3, $4, '修理中の交換の取り消し', $5) RETURNING id`,
        [unitId, s.slot, s.itemId, actor.userId, ticketId],
      )
    ).rows;
    await c.query(`UPDATE core.repair_swaps SET undone_at = now() WHERE id = $1`, [s.id]);
    // 前の交換で付けた部品に戻ったときは、その交換も続けて取り消せるようにする
    await c.query(`UPDATE core.repair_swaps SET installed_id = $3 WHERE ticket_id = $1 AND undone_at IS NULL AND installed_id = (SELECT removed_id FROM core.repair_swaps WHERE id = $2)`, [ticketId, s.id, back.id]);
    return "交換を取り消して、元の部品に戻しました。";
  });
}
