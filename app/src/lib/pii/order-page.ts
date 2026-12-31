import "server-only";
import { orderProgress } from "@/lib/allocations";
import { query } from "@/lib/db";
import type { OrderView } from "@/lib/order-page-calc";
import { orderTokenHash } from "@/lib/pii/order-contact";
import { piiQuery, piiReady } from "@/lib/pii/db";

// お客様が、注文確定メールのリンクから開く「進み具合のページ」の中身（仕様書 F16）。ログインなしで見せるものだけを選んで返す。
//   ・開けるのは、推測できない鍵が合うときだけ。注文番号では開けない
//   ・氏名・住所・電話・メール・金額・製品シリアル・管理番号・社内のメモは返さない

/** 鍵の合う、確定した直販の注文。合わなければ null */
export async function findOrder(token: unknown): Promise<{ orderId: number; customerId: number } | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token) || !piiReady()) return null;
  const [r] = await piiQuery<{ orderId: number; customerId: number }>(
    `SELECT c.order_id AS "orderId", c.customer_id AS "customerId" FROM pii.order_contacts c JOIN core.orders o ON o.id = c.order_id
      WHERE c.token_hash = $1 AND o.channel = 'direct' AND o.confirmed_at IS NOT NULL`,
    [orderTokenHash(token)],
  );
  return r ? { orderId: Number(r.orderId), customerId: Number(r.customerId) } : null;
}

export async function orderView(orderId: number): Promise<OrderView | null> {
  const [o] = await query<{ orderNo: string; status: string; orderedAt: Date; shippedAt: Date | null; carrier: string | null; shipBy: string | null; notice: string | null; noticeAt: Date | null }>(
    `SELECT o.external_order_no AS "orderNo", o.status, o.ordered_at AS "orderedAt", o.shipped_at AS "shippedAt", o.carrier, o.ship_by::text AS "shipBy",
            n.body AS notice, n.posted_at AS "noticeAt"
       FROM core.orders o LEFT JOIN core.order_notices n ON n.order_id = o.id AND n.resolved_at IS NULL AND o.status = 'open' WHERE o.id = $1`,
    [orderId],
  );
  if (!o) return null;
  const units = await orderProgress(orderId);
  return {
    orderNo: o.orderNo,
    orderedAt: o.orderedAt.toISOString(),
    shippedAt: o.shippedAt?.toISOString() ?? null,
    closed: o.status === "cancelled" ? "cancelled" : o.status === "returned" ? "returned" : null,
    carrier: o.shippedAt ? o.carrier : null,
    shipBy: o.status === "open" ? o.shipBy : null,
    notice: o.notice && o.noticeAt ? { body: o.notice, at: o.noticeAt.toISOString() } : null,
    units: units.map((u) => ({ name: u.skuName, stage: u.stage, trackingNo: u.stage === "shipped" ? u.trackingNo : null, confirmed: u.confirmedAt !== null })),
  };
}
