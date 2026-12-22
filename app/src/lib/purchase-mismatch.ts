import "server-only";
import { query } from "@/lib/db";

// メールの合計と、登録した合計がちがう仕入れ（docs/purchase-fix-design.md）。
//   ・メールの合計は、確定した下書き（purchase_drafts.total_amount）に残っている。仕入れの合計（明細の合計）と比べる
//   ・直したもの・「このままでよい」としたもの（purchase_corrections がある）は出ない
//   ・取消の仕入れと、メールの合計が読めなかったもの・手で登録したもの（下書きがない）は出ない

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
      WHERE p.kind = 'domestic' AND p.status <> 'cancelled' AND d.total_amount <> p.total_amount
        AND NOT EXISTS (SELECT 1 FROM core.purchase_corrections x WHERE x.purchase_id = p.id)
      ORDER BY p.ordered_on DESC, p.id DESC`,
  );
}
