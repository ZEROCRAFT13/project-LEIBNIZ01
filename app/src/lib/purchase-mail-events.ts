import "server-only";
import type { PoolClient } from "pg";
import { query } from "@/lib/db";

// 発送・配達のメールで読んだ知らせを、仕入れに反映する（仕様書 F3）。
//   ・発送：その仕入れに運送会社と追跡番号を登録する（輸送中。届いた荷物の送り状を読めば、その仕入れが開く）
//   ・配達済み：その仕入れを到着済みにする（時刻はメールを受け取った時刻）
//   ・仕入れが見つからない（下書きのまま）ときは待つ。下書きを確定したときと、Gmail を読むたびにもう一度探す
//   ・同じ注文番号の仕入れが2つ以上あって見分けがつかないとき、60日たっても見つからないときは飛ばす
// 呼ぶ側のトランザクション（実行者を設定済み。ルール7）の中で動く。

export const MAIL_EVENT_WAIT_DAYS = 60;

type Waiting = {
  id: number;
  supplier_name: string;
  order_no: string;
  event: "shipped" | "delivered";
  carrier: string | null;
  tracking_no: string | null;
  occurred_at: Date;
  stale: boolean;
};

/** 待っている知らせを反映する。orderNo を渡すと、その注文番号の知らせだけ */
export async function applyWaitingMailEvents(client: PoolClient, orderNo?: string): Promise<{ applied: number; skipped: number }> {
  const waiting = await client.query<Waiting>(
    `SELECT id, supplier_name, order_no, event, carrier, tracking_no, occurred_at,
            created_at < now() - make_interval(days => $2) AS stale
       FROM core.purchase_mail_events
      WHERE status = 'waiting' AND ($1::text IS NULL OR order_no = upper($1))
      ORDER BY id
      FOR UPDATE SKIP LOCKED`,
    [orderNo ?? null, MAIL_EVENT_WAIT_DAYS],
  );
  let applied = 0;
  let skipped = 0;
  const skip = async (id: number, note: string) => {
    await client.query(`UPDATE core.purchase_mail_events SET status = 'skipped', note = $2 WHERE id = $1`, [id, note]);
    skipped += 1;
  };

  for (const e of waiting.rows) {
    const found = await client.query<{ id: number; supplier: string }>(
      `SELECT p.id, s.name AS supplier
         FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id
        WHERE p.status <> 'cancelled' AND upper(p.supplier_order_no) = $1`,
      [e.order_no],
    );
    let hits = found.rows;
    if (hits.length > 1) hits = hits.filter((h) => h.supplier === e.supplier_name);
    if (found.rows.length === 0) {
      if (e.stale) await skip(e.id, `${MAIL_EVENT_WAIT_DAYS}日たっても、この注文番号の仕入れが見つかりませんでした。`);
      continue;
    }
    if (hits.length !== 1) {
      await skip(e.id, "同じ注文番号の仕入れが2つ以上あり、どれか決められませんでした。仕入れの画面で登録してください。");
      continue;
    }
    const purchaseId = hits[0].id;
    let note: string | null = null;
    if (e.event === "shipped") {
      const r = await client.query(
        `INSERT INTO core.purchase_shipments (purchase_id, carrier, tracking_no) VALUES ($1, $2, $3)
         ON CONFLICT (carrier, tracking_no) DO NOTHING`,
        [purchaseId, e.carrier, e.tracking_no],
      );
      if (r.rowCount === 0) note = "この追跡番号は、もう登録されていました。";
    } else {
      const r = await client.query(
        `UPDATE core.purchases SET arrived_at = $2 WHERE id = $1 AND arrived_at IS NULL`,
        [purchaseId, e.occurred_at],
      );
      if (r.rowCount === 0) note = "もう到着済みでした。";
    }
    await client.query(
      `UPDATE core.purchase_mail_events SET status = 'applied', purchase_id = $2, applied_at = now(), note = $3 WHERE id = $1`,
      [e.id, purchaseId, note],
    );
    applied += 1;
  }
  return { applied, skipped };
}

export type MailEventRow = {
  id: number;
  occurredAt: Date;
  supplierName: string;
  orderNo: string;
  event: "shipped" | "delivered";
  carrier: string | null;
  trackingNo: string | null;
  status: "waiting" | "applied" | "skipped";
  purchaseId: number | null;
  note: string | null;
  /** ローカルLLMが読んだ知らせ */
  byAi: boolean;
};

/** 最近読んだ発送・配達の知らせ（あとで仕入れのメールではないと分かったものは出さない） */
export async function listMailEvents(limit = 30): Promise<MailEventRow[]> {
  return query<MailEventRow>(
    `SELECT id, occurred_at AS "occurredAt", supplier_name AS "supplierName", order_no AS "orderNo", event, carrier,
            tracking_no AS "trackingNo", status, purchase_id AS "purchaseId", note, by_ai AS "byAi"
       FROM core.purchase_mail_events e
      WHERE NOT EXISTS (SELECT 1 FROM core.gmail_messages m WHERE m.message_id = e.message_id AND m.result = 'not_order')
      ORDER BY created_at DESC, id DESC LIMIT $1`,
    [limit],
  );
}
