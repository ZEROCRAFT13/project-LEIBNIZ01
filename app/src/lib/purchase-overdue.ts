import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { withActor } from "@/lib/db";
import { OPEN_GOODS_STATUSES, PURCHASE_OVERDUE_DAYS } from "@/lib/purchase-calc";
import { completeTask } from "@/lib/tasks";

const SYSTEM = { kind: "system" } as const;
const ref = (purchaseId: number) => `purchase:overdue:${purchaseId}`;

/**
 * 注文から決めた日数（10日）を過ぎても在庫反映済みにならない仕入れを、ToDo で知らせる（仕様書 F3）。
 * 在庫反映済み・取消になった仕入れの ToDo は閉じる。毎日1回呼ぶ。
 */
export async function checkOverduePurchases(today: string): Promise<{ notified: number; closed: number }> {
  return withActor(SYSTEM, async (c) => {
    const late = await c.query<{ id: number; supplier: string; order_no: string | null; ordered_on: string; status: string }>(
      `SELECT p.id, s.name AS supplier, p.supplier_order_no AS order_no, p.ordered_on, p.status
         FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id
        WHERE p.status = ANY($1) AND p.ordered_on < $2::date - $3::int
        ORDER BY p.ordered_on, p.id`,
      [OPEN_GOODS_STATUSES, today, PURCHASE_OVERDUE_DAYS],
    );
    for (const p of late.rows) {
      await notifyOnce(
        c,
        ref(p.id),
        `仕入れが在庫反映されていません：${p.supplier}${p.order_no ? `（${p.order_no}）` : ""}`,
        `${p.ordered_on} の注文から${PURCHASE_OVERDUE_DAYS}日を過ぎました。届いていれば入荷を、届かない分は「届かない分を閉じる」で閉じてください。仕入れの画面：/purchases/${p.id}`,
        "factory_manager",
      );
    }

    // もう在庫反映待ちでなくなった仕入れの ToDo は閉じる
    const done = await c.query<{ id: number }>(
      `SELECT t.id FROM core.tasks t
         JOIN core.purchases p ON t.source_ref = 'purchase:overdue:' || p.id
        WHERE t.source_kind = 'system' AND t.source_ref LIKE 'purchase:overdue:%'
          AND t.status IN ('todo', 'in_progress', 'awaiting_approval')
          AND NOT (p.status = ANY($1))
        FOR UPDATE OF t`,
      [OPEN_GOODS_STATUSES],
    );
    for (const t of done.rows) await completeTask(c, SYSTEM, t.id, null, { auto: true });
    return { notified: late.rows.length, closed: done.rows.length };
  });
}
