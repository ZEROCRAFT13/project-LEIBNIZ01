import "server-only";
import { emptyTotals, settlementDiff, type FinanceCategory, type SettlementTotals } from "@/lib/amazon/finance-calc";
import { query } from "@/lib/db";

// Amazon の入金と、その中身の一覧（画面用。読むだけ）。金額の合計は DB の行から足す（ルール5）。

export type SettlementRow = {
  id: number;
  settlementId: string;
  periodStart: Date;
  periodEnd: Date | null;
  depositDate: string | null;
  total: number;
  status: "Open" | "Closed";
  fundTransferStatus: string | null;
  beginningBalance: number | null;
  complete: boolean;
  transactions: number;
  totals: SettlementTotals;
  /** Amazon の入金額 − 取引の合計。締め前は null */
  diff: number | null;
};

export async function listSettlements(limit = 12): Promise<SettlementRow[]> {
  const rows = await query<Omit<SettlementRow, "totals" | "diff">>(
    `SELECT s.id, s.settlement_id AS "settlementId", s.period_start AS "periodStart", s.period_end AS "periodEnd",
            s.deposit_date AS "depositDate", s.total_amount AS total, s.processing_status AS status,
            s.fund_transfer_status AS "fundTransferStatus", s.beginning_balance AS "beginningBalance",
            s.transactions_complete AS complete,
            (SELECT count(*) FROM core.amazon_transactions t WHERE t.settlement_id = s.id)::int AS transactions
       FROM core.amazon_settlements s
      ORDER BY s.period_start DESC
      LIMIT $1`,
    [limit],
  );
  if (rows.length === 0) return [];
  const sums = await query<{ sid: number; category: FinanceCategory; amount: number }>(
    `SELECT t.settlement_id AS sid, l.category, sum(l.amount)::bigint AS amount
       FROM core.amazon_transaction_lines l JOIN core.amazon_transactions t ON t.id = l.transaction_id
      WHERE t.settlement_id = ANY($1::bigint[])
      GROUP BY 1, 2`,
    [rows.map((r) => r.id)],
  );
  return rows.map((r) => {
    const totals = emptyTotals();
    for (const x of sums) if (x.sid === r.id) totals[x.category] += x.amount;
    return { ...r, totals, diff: settlementDiff(r, totals) };
  });
}

export type OtherLabel = { label: string; lines: number; amount: number };

/** 区分が決まらなかった内訳（その他）を、名前ごとに（既定は直近90日）。区分のことばを足すときの手がかり */
export async function listOtherLabels(since: Date = new Date(Date.now() - 90 * 86_400_000), limit = 20): Promise<OtherLabel[]> {
  return query<OtherLabel>(
    `SELECT l.label, count(*)::int AS lines, sum(l.amount)::bigint AS amount
       FROM core.amazon_transaction_lines l JOIN core.amazon_transactions t ON t.id = l.transaction_id
      WHERE l.category = 'other' AND t.posted_at >= $1
      GROUP BY l.label
      ORDER BY abs(sum(l.amount)) DESC, l.label
      LIMIT $2`,
    [since, limit],
  );
}

export type TransactionKind = { sid: number; type: string; description: string | null; status: string | null; count: number; amount: number };

/** 入金ごとの、取引の種類・説明・状態ごとの件数と合計（検算が合わないときに、どの取引が多いかを見る） */
export async function listTransactionKinds(settlementIds: number[]): Promise<TransactionKind[]> {
  if (settlementIds.length === 0) return [];
  return query<TransactionKind>(
    `SELECT settlement_id AS sid, transaction_type AS type, description, status,
            count(*)::int AS count, sum(total_amount)::bigint AS amount
       FROM core.amazon_transactions
      WHERE settlement_id = ANY($1::bigint[])
      GROUP BY 1, 2, 3, 4
      ORDER BY 1, 2, 3, 4`,
    [settlementIds],
  );
}
