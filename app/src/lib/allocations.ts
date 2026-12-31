import "server-only";
import type { PoolClient } from "pg";
import { isMgmtNo, normalizeSearch } from "@/lib/codes";
import { query } from "@/lib/db";
import { lockOrder, Refused, run, type FbmResult } from "@/lib/fbm";
import { slotLabel } from "@/lib/labels";
import { planHolds, stageOf, type SlotNeed, type Stage } from "@/lib/progress-calc";

// 引き当て（仕様書 F16）：注文ごとに組む1台（または完成品の1台）を決め、これから付ける部品を確保する。
// 決まり（台数・機種・二重の引き当て・確保した部品を使わせない）は DB のトリガー（0113）が守る。
// 出荷のときの結びつけ（lib/fbm.ts の linkUnit）は別で、管理番号のシールを読んで行う

const FREE_UNIT = `u.status IN ('planned', 'assembling', 'inspecting', 'ready') AND u.asset_class = 'product'
  AND NOT EXISTS (SELECT 1 FROM core.order_allocations a WHERE a.unit_id = u.id AND a.released_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM core.order_units ou WHERE ou.unit_id = u.id AND ou.unlinked_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM core.fba_shipment_units su JOIN core.fba_shipments s ON s.id = su.shipment_id WHERE su.unit_id = u.id AND s.status <> 'cancelled')`;

export type OrderUnitProgress = {
  skuName: string;
  /** 引き当て・結びつけのどちらもなければ null */
  mgmtNo: string | null;
  unitStatus: string | null;
  stage: Stage;
  trackingNo: string | null;
  /** お客様が、届いた製品のシリアルを入れて確かめた日時 */
  confirmedAt: Date | null;
  /** 引き当てがある（外せる） */
  allocated: boolean;
  /** まだ付いていない、確保した部品の数 */
  held: number;
};

/** 注文の1台ずつの進み具合。まだ引き当てていない台も1行ずつ出す */
export async function orderProgress(orderId: number): Promise<OrderUnitProgress[]> {
  const [lines, units] = await Promise.all([
    query<{ skuId: number; skuName: string; qty: number; shipped: boolean }>(
      `SELECT l.sku_id AS "skuId", k.name AS "skuName", l.qty, o.status IN ('shipped', 'delivered', 'returned') AS shipped
         FROM core.order_lines l JOIN core.orders o ON o.id = l.order_id JOIN core.skus k ON k.id = l.sku_id WHERE l.order_id = $1 ORDER BY l.id`,
      [orderId],
    ),
    query<{ skuId: number; mgmtNo: string; unitStatus: string; inspected: boolean; softwarePassed: boolean; trackingNo: string | null; confirmedAt: Date | null; allocated: boolean; held: number }>(
      `SELECT u.sku_id AS "skuId", u.mgmt_no AS "mgmtNo", u.status AS "unitStatus", ou.tracking_no AS "trackingNo", ou.customer_confirmed_at AS "confirmedAt", a.id IS NOT NULL AS allocated,
              EXISTS (SELECT 1 FROM core.inspections i WHERE i.unit_id = u.id) AS inspected,
              EXISTS (SELECT 1 FROM core.inspections i WHERE i.unit_id = u.id AND i.stage = 'software' AND i.result = 'pass') AS "softwarePassed",
              (SELECT coalesce(sum(h.qty), 0) FROM core.v_part_holds h WHERE h.unit_id = u.id)::int AS held
         FROM core.units u
         LEFT JOIN core.order_allocations a ON a.unit_id = u.id AND a.order_id = $1 AND a.released_at IS NULL
         LEFT JOIN core.order_units ou ON ou.unit_id = u.id AND ou.order_id = $1 AND ou.unlinked_at IS NULL AND ou.link_method = 'shipping'
        WHERE a.id IS NOT NULL OR ou.id IS NOT NULL
        ORDER BY coalesce(a.allocated_at, ou.linked_at), u.id`,
      [orderId],
    ),
  ]);
  return lines.flatMap((l) => {
    const mine = units.filter((u) => u.skuId === l.skuId).map((u) => ({ ...u, skuName: l.skuName, stage: stageOf({ ...u, shipped: l.shipped }) }));
    const rest = Array.from({ length: Math.max(0, l.qty - mine.length) }, () => ({
      skuName: l.skuName, mgmtNo: null, unitStatus: null, trackingNo: null, confirmedAt: null, allocated: false, held: 0,
      stage: stageOf({ unitStatus: null, inspected: false, softwarePassed: false, shipped: l.shipped }),
    }));
    return [...mine, ...rest].map(({ skuName, mgmtNo, unitStatus, stage, trackingNo, confirmedAt, allocated, held }) => ({ skuName, mgmtNo, unitStatus, stage, trackingNo, confirmedAt, allocated, held }));
  });
}

/** 引き当てられる個体（完成に近い順） */
export async function allocatableUnits(orderId: number): Promise<{ mgmtNo: string; status: string }[]> {
  return query(
    `SELECT u.mgmt_no AS "mgmtNo", u.status FROM core.units u
      WHERE u.sku_id IN (SELECT sku_id FROM core.order_lines WHERE order_id = $1) AND ${FREE_UNIT}
      ORDER BY array_position(ARRAY['ready', 'inspecting', 'assembling', 'planned'], u.status), u.created_at LIMIT 30`,
    [orderId],
  );
}

/** まだ付いていない「必ず付ける」枠と、使ってよい型番ごとの空いている在庫 */
async function needs(c: PoolClient, unitId: number, skuId: number): Promise<SlotNeed[]> {
  const slots = (
    await c.query<{ id: number; slot: string; qty: number; models: number[] }>(
      `SELECT s.id, s.slot, (s.qty - (SELECT count(*) FROM core.unit_parts up WHERE up.unit_id = $1 AND up.slot = s.slot AND up.removed_at IS NULL))::int AS qty,
              ARRAY(SELECT o.part_model_id::int FROM core.sku_slot_options o WHERE o.slot_id = s.id ORDER BY 1) AS models
         FROM core.sku_slots s WHERE s.sku_id = $2 AND s.required AND NOT s.any_part ORDER BY s.sort_order, s.id`,
      [unitId, skuId],
    )
  ).rows;
  const ids = [...new Set(slots.flatMap((s) => s.models))].sort((a, b) => a - b);
  for (const id of ids) await c.query(`SELECT pg_advisory_xact_lock(hashtext('part-hold:' || $1::bigint))`, [id]); // 0113 の確かめと同じ鍵
  const free = (
    await c.query<{ id: number; name: string; free: number }>(
      `SELECT m.id::int AS id, m.name, ((SELECT count(*) FROM core.part_items p WHERE p.part_model_id = m.id AND p.status = 'in_stock' AND p.asset_class = 'parts_inventory')
              - (SELECT coalesce(sum(h.qty), 0) FROM core.v_part_holds h WHERE h.part_model_id = m.id))::int AS free
         FROM core.part_models m WHERE m.id = ANY($1)`,
      [ids],
    )
  ).rows;
  return slots.map((s) => ({ slot: s.slot, qty: s.qty, models: free.filter((m) => s.models.includes(m.id)) }));
}

async function allocate(c: PoolClient, actorId: number, orderId: number, unit: { id: number; mgmtNo: string; skuId: number; status: string }): Promise<FbmResult> {
  const r = await c.query<{ id: number }>(`INSERT INTO core.order_allocations (order_id, unit_id, allocated_by) VALUES ($1, $2, $3) RETURNING id`, [orderId, unit.id, actorId]);
  if (unit.status !== "planned" && unit.status !== "assembling") return { ok: true, message: `${unit.mgmtNo} を引き当てました。` };
  const { holds, missing } = planHolds(await needs(c, unit.id, unit.skuId));
  const names = missing.map((s) => slotLabel[s] ?? s).join("、");
  // これから組む1台は、部品がそろわなければ引き当てない（お客様に「パーツの引き当て完了」と見せるため）
  if (missing.length > 0 && unit.status === "planned") throw new Refused(`部品が足りないので引き当てられません（${names}）。`);
  for (const h of holds) {
    await c.query(`INSERT INTO core.part_holds (allocation_id, slot, part_model_id, qty) VALUES ($1, $2, $3, $4)`, [r.rows[0].id, h.slot, h.modelId, h.qty]);
  }
  return { ok: true, message: `${unit.mgmtNo} を引き当てました。${missing.length > 0 ? `在庫が足りず、確保できなかった部品があります（${names}）。` : "部品を確保しました。"}` };
}

/** これから組む1台を作って引き当て、部品を確保する */
export async function allocateNew(actorId: number, orderId: number): Promise<FbmResult> {
  return run(actorId, async (c) => {
    await lockOrder(c, orderId);
    const [l] = (
      await c.query<{ skuId: number }>(
        `SELECT l.sku_id AS "skuId" FROM core.order_lines l
          WHERE l.order_id = $1 AND l.qty > (SELECT count(*) FROM core.units u WHERE u.sku_id = l.sku_id
            AND (EXISTS (SELECT 1 FROM core.order_allocations a WHERE a.unit_id = u.id AND a.order_id = $1 AND a.released_at IS NULL)
                 OR EXISTS (SELECT 1 FROM core.order_units ou WHERE ou.unit_id = u.id AND ou.order_id = $1 AND ou.unlinked_at IS NULL)))
          ORDER BY l.id LIMIT 1`,
        [orderId],
      )
    ).rows;
    if (!l) throw new Refused("注文の台数は、もう引き当ててあります。");
    const u = (await c.query<{ id: number; mgmt_no: string }>(`INSERT INTO core.units (sku_id, status) VALUES ($1, 'planned') RETURNING id, mgmt_no`, [l.skuId])).rows[0];
    return allocate(c, actorId, orderId, { id: u.id, mgmtNo: u.mgmt_no, skuId: l.skuId, status: "planned" });
  });
}

/** もうある1台（完成品・組立中・検品中）を引き当てる */
export async function allocateUnit(actorId: number, orderId: number, rawMgmtNo: string): Promise<FbmResult> {
  const mgmtNo = normalizeSearch(rawMgmtNo);
  if (!isMgmtNo(mgmtNo)) return { ok: false, message: "管理番号を選んでください。" };
  return run(actorId, async (c) => {
    await lockOrder(c, orderId);
    const [u] = (await c.query<{ id: number; sku_id: number; status: string }>(`SELECT id, sku_id, status FROM core.units WHERE mgmt_no = $1 FOR UPDATE`, [mgmtNo])).rows;
    if (!u) throw new Refused(`${mgmtNo} という個体はありません。`);
    const busy = await c.query(`SELECT 1 FROM core.order_allocations WHERE unit_id = $1 AND released_at IS NULL`, [u.id]);
    if (busy.rowCount) throw new Refused(`${mgmtNo} は、もう引き当ててあります。`);
    return allocate(c, actorId, orderId, { id: u.id, mgmtNo, skuId: u.sku_id, status: u.status });
  });
}

/** 引き当てを外す（確保した部品も戻る）。個体はそのまま残る */
export async function releaseAllocation(actorId: number, orderId: number, rawMgmtNo: string): Promise<FbmResult> {
  const mgmtNo = normalizeSearch(rawMgmtNo);
  return run(actorId, async (c) => {
    await lockOrder(c, orderId);
    const linked = await c.query(
      `SELECT 1 FROM core.order_units ou JOIN core.units u ON u.id = ou.unit_id WHERE ou.order_id = $1 AND u.mgmt_no = $2 AND ou.unlinked_at IS NULL`,
      [orderId, mgmtNo],
    );
    if (linked.rowCount) throw new Refused("出荷する個体に入っています。先にそちらを外してください。");
    const r = await c.query(
      `UPDATE core.order_allocations a SET released_at = now(), release_reason = '画面で外した' FROM core.units u
        WHERE u.id = a.unit_id AND a.order_id = $1 AND u.mgmt_no = $2 AND a.released_at IS NULL`,
      [orderId, mgmtNo],
    );
    if (r.rowCount !== 1) throw new Refused(`${mgmtNo} は、この注文に引き当てていません。`);
    return { ok: true, message: `${mgmtNo} の引き当てを外しました。` };
  });
}
