import "server-only";
import type { PoolClient } from "pg";
import { query } from "@/lib/db";
import type { FbmOrderInput } from "@/lib/fbm-calc";
import { getFbmOrder, lockOrder, ORDER_COLUMNS, Refused, run, shipByDue, type FbmOrderDetail, type FbmOrderRow, type FbmResult } from "@/lib/fbm";
import { cancelTask, createTask, findOpenTask } from "@/lib/tasks";

// 直販の注文（仕様書 F16）。まずは手で登録する。登録 → 確定 → 個体を結びつけて発送。
// 個体の結びつけ・送り状番号・発送・取り消しは、Amazon の自社出荷と同じ処理（lib/fbm.ts）を使う。
// お客様のメールアドレスはここでは扱わない（lib/pii/order-contact.ts）。
// actorId は、呼ぶ側（app/direct/actions.ts）が requireManager でログインから決めたものを渡す。

export type DirectSku = { id: number; code: string; name: string; listPrice: number | null };

/** 直販で選べる機種（使っている PC の機種） */
export async function listDirectSkus(): Promise<DirectSku[]> {
  return query<DirectSku>(`SELECT id, code, name, list_price AS "listPrice" FROM core.skus WHERE active AND kind = 'pc' ORDER BY code`);
}

export type DirectOrderRow = FbmOrderRow & { confirmedAt: Date | null };

/** 直販の注文（終わっていないものが上。終わったものは直近の分だけ） */
export async function listDirectOrders(): Promise<DirectOrderRow[]> {
  return query<DirectOrderRow>(
    `SELECT ${ORDER_COLUMNS}, o.confirmed_at AS "confirmedAt"
       FROM core.orders o
      WHERE o.channel = 'direct' AND (o.status = 'open' OR o.created_at > now() - interval '60 days')
      ORDER BY o.status <> 'open', o.confirmed_at IS NOT NULL, o.ship_by NULLS LAST, o.ordered_at DESC
      LIMIT 200`,
  );
}

export type DirectOrderDetail = FbmOrderDetail & { confirmedAt: Date | null; confirmedBy: string | null; orderedLocal: string };

export async function getDirectOrder(id: number): Promise<DirectOrderDetail | null> {
  const o = await getFbmOrder(id, "direct");
  if (!o) return null;
  const [c] = await query<Pick<DirectOrderDetail, "confirmedAt" | "confirmedBy" | "orderedLocal">>(
    `SELECT o.confirmed_at AS "confirmedAt", u.display_name AS "confirmedBy",
            to_char(o.ordered_at AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD"T"HH24:MI') AS "orderedLocal"
       FROM core.orders o LEFT JOIN core.users u ON u.id = o.confirmed_by WHERE o.id = $1`,
    [id],
  );
  return { ...o, ...c };
}

async function skuCode(client: PoolClient, skuId: number): Promise<string> {
  const r = await client.query<{ code: string }>(`SELECT code FROM core.skus WHERE id = $1 AND active AND kind = 'pc'`, [skuId]);
  if (!r.rows[0]) throw new Refused("その機種は選べません。");
  return r.rows[0].code;
}

async function shipTask(client: PoolClient, actorId: number, orderId: number, code: string, input: FbmOrderInput): Promise<void> {
  await createTask(client, { kind: "user", userId: actorId }, {
    title: `直販：${input.orderNo}（${code} × ${input.qty}）を出荷する`,
    description: "内容を確かめて注文を確定 → 個体を結びつける → 送り状番号を入れて発送",
    roleCode: "factory_manager",
    sourceKind: "system",
    sourceRef: `order:${orderId}`,
    dueAt: await shipByDue(client, input.shipBy),
  });
}

/** 直販の注文を登録する（まだ確定しない。お客様には何も送らない） */
export async function createDirectOrder(actorId: number, input: FbmOrderInput): Promise<FbmResult & { id?: number }> {
  return run(actorId, async (client) => {
    const code = await skuCode(client, input.skuId);
    const r = await client.query<{ id: number }>(
      `INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount, ship_by, note, created_by)
       VALUES ('direct', $1, false, $2, $3, $4, $5, $6) RETURNING id`,
      [input.orderNo, input.orderedAt, input.totalAmount, input.shipBy, input.note, actorId],
    );
    const id = r.rows[0].id;
    await client.query(
      `INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) VALUES ($1, $2, $3, $4, $5)`,
      [id, input.skuId, code, input.qty, input.totalAmount / input.qty],
    );
    await shipTask(client, actorId, id, code, input);
    return { ok: true, id, message: `注文 ${input.orderNo} を登録しました。` };
  });
}

/** 確定する前なら、登録した内容を直せる */
export async function updateDirectOrder(actorId: number, orderId: number, input: FbmOrderInput): Promise<FbmResult> {
  return run(actorId, async (client) => {
    const o = await lockOrder(client, orderId);
    if (o.channel !== "direct") throw new Refused("直販の注文ではありません。");
    if (o.status !== "open" || o.confirmed) throw new Refused("確定した注文の内容は直せません。取り消して、登録し直してください。");
    const code = await skuCode(client, input.skuId);
    await client.query(
      `UPDATE core.orders SET external_order_no = $2, ordered_at = $3, total_amount = $4, ship_by = $5, note = $6 WHERE id = $1`,
      [orderId, input.orderNo, input.orderedAt, input.totalAmount, input.shipBy, input.note],
    );
    await client.query(
      `UPDATE core.order_lines SET sku_id = $2, description = $3, qty = $4, unit_price = $5 WHERE order_id = $1`,
      [orderId, input.skuId, code, input.qty, input.totalAmount / input.qty],
    );
    // ToDo は題と期限が変わるので、作り直す
    const task = await findOpenTask(client, "system", `order:${orderId}`);
    if (task) await cancelTask(client, { kind: "user", userId: actorId }, task.id, "注文の内容を直した");
    await shipTask(client, actorId, orderId, code, input);
    return { ok: true, message: "内容を直しました。" };
  });
}

/** 内容を確かめて、注文を確定する（承諾）。あとから確定は取り消せない（注文の取り消しはできる） */
export async function confirmDirectOrder(actorId: number, orderId: number): Promise<FbmResult> {
  return run(actorId, async (client) => {
    const o = await lockOrder(client, orderId);
    if (o.channel !== "direct") throw new Refused("直販の注文ではありません。");
    if (o.status !== "open") throw new Refused("この注文は受付中ではありません。");
    if (o.confirmed) throw new Refused("この注文は、もう確定しています。");
    await client.query(`UPDATE core.orders SET confirmed_at = now(), confirmed_by = $2 WHERE id = $1`, [orderId, actorId]);
    return { ok: true, message: `注文 ${o.external_order_no} を確定しました。` };
  });
}
