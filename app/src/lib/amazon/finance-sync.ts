import "server-only";
import type { PoolClient } from "pg";
import { countsInPayout, mapGroup, mapTransaction, type MappedTransaction } from "@/lib/amazon/finance-calc";
import { notifyOnce } from "@/lib/amazon/order-sync";
import type { FinanceApi } from "@/lib/amazon/sp-api";
import { query, withActor } from "@/lib/db";
import { completeTask, findOpenTask, type Actor } from "@/lib/tasks";

// Amazon の入金と取引を SP-API（Finances API）から取り込む（Cloud Scheduler から毎日・画面の「今すぐ取り込む」）。
//   1. 直近 WINDOW_DAYS 日に始まった入金のまとまりを取る（取り込み終えていない古いまとまりがあれば、そこからにする）
//   2. まだ取り込み終えていないまとまりごとに、取引を全部取り直し、そのまとまりの取引と内訳を入れ替える
//      支払い保留の「元の取引」（DEFERRED・DEFERRED_RELEASED）は入れない。入金に入るのは保留が解けたときの取引だけ
//   3. 締まったまとまり（Closed）を、読めない取引なしで取り込めたら「取り込み終えた」にする。以後は変えない
// 実行者は system（ルール7）。記録は integration_runs に件数だけ（注文番号や金額は残さない）。
// 失敗したら ToDo に出し、次に成功したら自動で閉じる。

const SYSTEM: Actor = { kind: "system" };
const KIND = "amazon_finance";
export const WINDOW_DAYS = 90;
const MAX_BACK_DAYS = 400;

export type FinanceSyncSummary = {
  groups: number;
  /** 取引を取り直したまとまり */
  refreshed: number;
  /** 今回、取り込み終えた（締まった）まとまり */
  completed: number;
  transactions: number;
  /** 数えなかった、支払い保留の元の取引 */
  deferred: number;
  /** 読めなかった取引（円でない・日時がないなど）。そのまとまりは取り込み終えたことにしない */
  skippedTransactions: number;
  /** 読めなかったまとまり（円でないなど） */
  skippedGroups: number;
};
export type FinanceSyncResult = { ok: true; runId: number; summary: FinanceSyncSummary } | { ok: false; runId: number | null; error: string };

async function insertTransaction(c: PoolClient, settlementId: number, t: MappedTransaction) {
  const r = await c.query<{ id: number }>(
    `INSERT INTO core.amazon_transactions
       (settlement_id, transaction_key, transaction_type, description, status, posted_at, order_no, seller_sku, quantity, total_amount)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [settlementId, t.key, t.type, t.description, t.status, t.postedAt, t.orderNo, t.sellerSku, t.quantity, t.total],
  );
  if (t.lines.length === 0) return;
  await c.query(
    `INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount)
     SELECT $1, n, label, category, amount
       FROM unnest($2::text[], $3::text[], $4::bigint[]) WITH ORDINALITY AS x(label, category, amount, n)`,
    [r.rows[0].id, t.lines.map((l) => l.label), t.lines.map((l) => l.category), t.lines.map((l) => l.amount)],
  );
}

export async function syncAmazonFinance(api: FinanceApi, mode: "incremental" | "manual", now: Date = new Date()): Promise<FinanceSyncResult> {
  const run = await withActor(SYSTEM, (c) =>
    c.query<{ id: number }>(`INSERT INTO core.integration_runs (kind, mode) VALUES ($1, $2) RETURNING id`, [KIND, mode]),
  );
  const runId = run.rows[0].id;
  try {
    const [oldest] = await query<{ start: Date | null }>(
      `SELECT min(period_start) AS start FROM core.amazon_settlements WHERE NOT transactions_complete AND period_start > $1`,
      [new Date(now.getTime() - MAX_BACK_DAYS * 86_400_000)],
    );
    let from = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
    if (oldest.start && oldest.start < from) from = oldest.start;

    const raw = await api.listSettlementGroups(from);
    const groups = raw.map(mapGroup);
    const summary: FinanceSyncSummary = {
      groups: raw.length,
      refreshed: 0,
      completed: 0,
      transactions: 0,
      deferred: 0,
      skippedTransactions: 0,
      skippedGroups: groups.filter((g) => g === null).length,
    };
    const done = new Set(
      (await query<{ sid: string }>(`SELECT settlement_id AS sid FROM core.amazon_settlements WHERE transactions_complete`)).map((r) => r.sid),
    );

    for (const g of groups) {
      if (!g || done.has(g.groupId)) continue;
      const all = await api.listGroupTransactions(g.groupId);
      const counted = all.filter(countsInPayout);
      const mapped = counted.map((t, i) => mapTransaction(t, i));
      const txs = mapped.flatMap((m) => (m.ok ? [m.tx] : []));
      const skipped = mapped.length - txs.length;
      // 同じ ID の取引が2回来たら、あとのほうを使う
      const unique = [...new Map(txs.map((t) => [t.key, t])).values()];
      const complete = g.status === "Closed" && skipped === 0;

      await withActor(SYSTEM, async (c) => {
        const s = await c.query<{ id: number }>(
          `INSERT INTO core.amazon_settlements
             (settlement_id, period_start, period_end, deposit_date, total_amount, processing_status, fund_transfer_status, beginning_balance)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (settlement_id) DO UPDATE SET
             period_start = EXCLUDED.period_start, period_end = EXCLUDED.period_end, deposit_date = EXCLUDED.deposit_date,
             total_amount = EXCLUDED.total_amount, processing_status = EXCLUDED.processing_status,
             fund_transfer_status = EXCLUDED.fund_transfer_status, beginning_balance = EXCLUDED.beginning_balance
           WHERE (amazon_settlements.period_start, amazon_settlements.period_end, amazon_settlements.deposit_date,
                  amazon_settlements.total_amount, amazon_settlements.processing_status,
                  amazon_settlements.fund_transfer_status, amazon_settlements.beginning_balance)
             IS DISTINCT FROM (EXCLUDED.period_start, EXCLUDED.period_end, EXCLUDED.deposit_date, EXCLUDED.total_amount,
                  EXCLUDED.processing_status, EXCLUDED.fund_transfer_status, EXCLUDED.beginning_balance)
           RETURNING id`,
          [g.groupId, g.periodStart, g.periodEnd, g.depositDate, g.total, g.status, g.fundTransferStatus, g.beginningBalance],
        );
        // 変わっていなければ更新しない（監査ログを増やさない）。そのときは ID だけ読む
        const sid =
          s.rows[0]?.id ??
          (await c.query<{ id: number }>(`SELECT id FROM core.amazon_settlements WHERE settlement_id = $1`, [g.groupId])).rows[0].id;
        await c.query(`DELETE FROM core.amazon_transactions WHERE settlement_id = $1`, [sid]);
        for (const t of unique) await insertTransaction(c, sid, t);
        if (complete) await c.query(`UPDATE core.amazon_settlements SET transactions_complete = true WHERE id = $1`, [sid]);
      });
      summary.refreshed++;
      if (complete) summary.completed++;
      summary.transactions += unique.length;
      summary.deferred += all.length - counted.length;
      summary.skippedTransactions += skipped;
    }

    await withActor(SYSTEM, async (c) => {
      await c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = true, summary = $2 WHERE id = $1`, [
        runId,
        JSON.stringify(summary),
      ]);
      const alarm = await findOpenTask(c, "system", "sync:amazon_finance");
      if (alarm) await completeTask(c, SYSTEM, alarm.id, null, { recoveredRunId: runId });
    });
    return { ok: true, runId, summary };
  } catch (error) {
    const message = (error instanceof Error ? error.message : "不明なエラー").slice(0, 300);
    await withActor(SYSTEM, async (c) => {
      await c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = false, error = $2 WHERE id = $1`, [runId, message]);
      await notifyOnce(
        c,
        "sync:amazon_finance",
        "Amazon の入金・売上の取り込みが失敗しています",
        `入金と売上・手数料の一覧が古いままになります。直ったら自動で閉じます。最後のエラー：${message}`,
        "ceo",
      );
    });
    return { ok: false, runId, error: message };
  }
}

export type FinanceSyncHealth = { lastSuccessAt: Date | null; lastError: string | null; stale: boolean };

/** 取り込みの様子（画面用。毎日動くので、30時間以上成功していなければ stale） */
export async function getFinanceSyncHealth(configured: boolean): Promise<FinanceSyncHealth> {
  const [r] = await query<{ lastSuccessAt: Date | null; lastError: string | null; lastRunOk: boolean | null }>(
    `SELECT (SELECT max(finished_at) FROM core.integration_runs WHERE kind = $1 AND ok) AS "lastSuccessAt",
            (SELECT error FROM core.integration_runs WHERE kind = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1) AS "lastError",
            (SELECT ok FROM core.integration_runs WHERE kind = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1) AS "lastRunOk"`,
    [KIND],
  );
  const stale = configured && (!r.lastSuccessAt || Date.now() - r.lastSuccessAt.getTime() > 30 * 3600_000);
  return { lastSuccessAt: r.lastSuccessAt, lastError: r.lastRunOk === false ? r.lastError : null, stale };
}
