import "server-only";
import type { PoolClient } from "pg";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor } from "@/lib/db";
import { completeTask, findOpenTask } from "@/lib/tasks";

// メールの合計と、登録した合計がちがう仕入れ（docs/purchase-fix-design.md）。
//   ・メールの合計は、確定した下書き（purchase_drafts.total_amount）に残っている。仕入れの合計（明細の合計）と比べる
//   ・直したもの・「このままでよい」としたもの（purchase_corrections がある）は出ない
//   ・取消の仕入れと、メールの合計が読めなかったもの・手で登録したもの（下書きがない）は出ない
// 確定したときに合計がちがえば、仕入れごとに ToDo を1つ出し、この一覧から外れたら閉じる（C。自動でも手でも同じ）

export type MismatchRow = {
  id: number;
  supplier: string;
  orderNo: string | null;
  orderedOn: string;
  /** メールに書いてあった合計 */
  mailTotal: number;
  /** 仕入れの合計（明細の合計） */
  total: number;
  /** 自動で確定したもの（人が下書きから確定したものは false） */
  auto: boolean;
  received: number;
  expected: number;
  /** freee への記帳：none＝まだ、sent＝送っている途中か、送ったか分からない、registered＝登録済み */
  freee: "none" | "sent" | "registered";
};

/** 一覧に出す条件（p＝仕入れ、d＝その下書き）。ToDo を閉じるかどうかも、これで決める */
const IS_MISMATCHED = `p.kind = 'domestic' AND p.status <> 'cancelled' AND d.total_amount <> p.total_amount
        AND NOT EXISTS (SELECT 1 FROM core.purchase_corrections x WHERE x.purchase_id = p.id)`;

/** 合計がちがう国内の仕入れ（注文日の新しい順） */
export async function listMismatchedPurchases(): Promise<MismatchRow[]> {
  return query<MismatchRow>(
    `SELECT p.id, s.name AS supplier, p.supplier_order_no AS "orderNo", p.ordered_on AS "orderedOn",
            d.total_amount AS "mailTotal", p.total_amount AS total,
            coalesce(d.auto_note LIKE '自動で確定しました%', false) AS auto,
            (SELECT count(*) FROM core.part_items i JOIN core.purchase_lines l ON l.id = i.purchase_line_id
              WHERE l.purchase_id = p.id)::int AS received,
            (SELECT coalesce(sum(l.qty - l.closed_qty), 0) FROM core.purchase_lines l
              WHERE l.purchase_id = p.id AND l.part_model_id IS NOT NULL)::int AS expected,
            CASE f.status WHEN 'registered' THEN 'registered' WHEN 'sending' THEN 'sent' WHEN 'unknown' THEN 'sent' ELSE 'none' END AS freee
       FROM core.purchases p
       JOIN core.purchase_drafts d ON d.purchase_id = p.id
       JOIN core.suppliers s ON s.id = p.supplier_id
       LEFT JOIN core.freee_deals f ON f.source_type = 'purchase' AND f.source_id = p.id
      WHERE ${IS_MISMATCHED}
      ORDER BY p.ordered_on DESC, p.id DESC`,
  );
}

const TODO_PREFIX = "purchase:mismatch:";
/** 前の、全体で1つだけの ToDo（今は作らない） */
const OLD_TODO = "purchase-auto:mismatch";

/** 合計がちがうまま登録した仕入れの ToDo を出す（確定と同じトランザクションの中で） */
export async function notifyMismatch(c: PoolClient, purchaseId: number, mailTotal: number, total: number): Promise<void> {
  const [p] = (
    await c.query<{ supplier: string; orderNo: string | null }>(
      `SELECT s.name AS supplier, p.supplier_order_no AS "orderNo" FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id WHERE p.id = $1`,
      [purchaseId],
    )
  ).rows;
  const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;
  await notifyOnce(
    c,
    `${TODO_PREFIX}${purchaseId}`,
    `仕入れの合計がメールとちがいます：${p.supplier}${p.orderNo ? `（${p.orderNo}）` : ""}`,
    `メールの合計 ${yen(mailTotal)}、登録した合計 ${yen(total)}です。引き落としの額を確かめ、「明細と合計を直す」で直すか、直さなくてよければ「このままでよい」にしてください：/purchases/${purchaseId}`,
    "factory_manager",
  );
}

/** 直した・「このままでよい」にした仕入れの ToDo を閉じる（同じトランザクションの中で） */
export async function closeMismatchTodo(c: PoolClient, actorId: number, purchaseId: number): Promise<void> {
  const t = await findOpenTask(c, "system", `${TODO_PREFIX}${purchaseId}`);
  if (t) await completeTask(c, { kind: "user", userId: actorId }, t.id, null, { auto: true });
}

/**
 * 一覧から外れた仕入れ（取消など）の ToDo が残っていれば閉じる。前の「全体で1つ」の ToDo は、一覧が空になったら閉じる。毎日1回呼ぶ
 */
export async function closeStaleMismatchTodos(): Promise<number> {
  return withActor({ kind: "system" }, async (c) => {
    const stale = await c.query<{ id: number }>(
      `WITH m AS (SELECT p.id FROM core.purchases p JOIN core.purchase_drafts d ON d.purchase_id = p.id WHERE ${IS_MISMATCHED})
       SELECT t.id FROM core.tasks t
        WHERE t.source_kind = 'system' AND t.status IN ('todo', 'in_progress', 'awaiting_approval')
          AND ((t.source_ref LIKE $1 || '%' AND NOT EXISTS (SELECT 1 FROM m WHERE t.source_ref = $1 || m.id))
               OR (t.source_ref = $2 AND NOT EXISTS (SELECT 1 FROM m)))
        FOR UPDATE OF t`,
      [TODO_PREFIX, OLD_TODO],
    );
    for (const t of stale.rows) await completeTask(c, { kind: "system" }, t.id, null, { auto: true });
    return stale.rows.length;
  });
}
