import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor, type Actor } from "@/lib/db";
import { freeeGet, type FreeeConfig, type Fetch } from "@/lib/freee/client";
import { getFreeeAccess } from "@/lib/freee/connection";
import {
  enabledByDefault,
  entrySideFilter,
  mapWalletables,
  mapWalletTxns,
  statementWindow,
  type WalletableType,
} from "@/lib/freee/statements-calc";
import { keepBankLine } from "@/lib/expense-calc";
import { applyExpenseRules, loadExpenseRules } from "@/lib/expenses";
import { autoMatchStatements, loadStatementNames } from "@/lib/statement-matching";
import { completeTask, findOpenTask } from "@/lib/tasks";

// freee が銀行・カードから取り込んだ明細を、freee の API から読んで core.statement_lines に入れる（仕様書 F8）。
//   毎日（freee のトークン更新と一緒に）と、画面のボタンで。読むのは口座ごとに「読む」にしたものだけ。
//   freee はあとから古い日付の明細を足すことがあるので、毎回さかのぼって読み直す（同じ明細は上書き）。
//   銀行の出金は、仕入先に登録した「明細に出る名前」に合うものだけを残す（外注費や私的な支払いを入れない）。
//   読んだあとに、候補が1つだけの明細を自動で照合する。

const KIND = "freee_statements";
const LOOKBACK_DAYS = 60;
const PAGE = 100; // freee の上限
const MAX_PAGES = 50; // 1つの口座で 5,000 件まで（それより多ければ止めて知らせる）

export type StatementSyncSummary = {
  walletables: number;
  read: number;
  fetched: number;
  inserted: number;
  updated: number;
  skipped: number;
  /** 残さなかった銀行の出金（仕入先・デビット・経費のルールのどれにも当たらない）の件数と合計 */
  notSupplier: number;
  notSupplierAmount: number;
  /** ルールで経費の区分を付けた明細 */
  expenses: number;
  /** 自動で照合した数 */
  matched: number;
};

export type StatementSyncResult = { ok: true; summary: StatementSyncSummary } | { ok: false; error: string; needsReauth?: boolean };

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** freee から口座と明細を読む */
export async function syncFreeeStatements(
  config: FreeeConfig,
  actor: Actor,
  mode: "manual" | "scheduled",
  today: string,
  f: Fetch = fetch,
  pause: (ms: number) => Promise<unknown> = wait,
): Promise<StatementSyncResult> {
  const run = await withActor(actor, (c) =>
    c.query<{ id: number }>(`INSERT INTO core.integration_runs (kind, mode) VALUES ($1, $2) RETURNING id`, [KIND, mode]),
  );
  const runId = run.rows[0].id;
  const finish = async (ok: boolean, error: string | null, summary: Partial<StatementSyncSummary>) =>
    withActor(actor, (c) =>
      c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = $2, error = $3, summary = $4 WHERE id = $1`, [
        runId,
        ok,
        error?.slice(0, 300) ?? null,
        JSON.stringify(summary),
      ]),
    );

  const summary: StatementSyncSummary = { walletables: 0, read: 0, fetched: 0, inserted: 0, updated: 0, skipped: 0, notSupplier: 0, notSupplierAmount: 0, matched: 0, expenses: 0 };
  const access = await getFreeeAccess(config, actor, f);
  if (!access.ok) {
    await finish(false, access.error, summary);
    return { ok: false, error: access.error, needsReauth: access.needsReauth };
  }
  const { accessToken, companyId } = access.access;

  try {
    // 口座：新しいものは足す（銀行・カードは読む）。名前は freee に合わせる
    const walletables = mapWalletables(await freeeGet(accessToken, "/api/1/walletables", { company_id: String(companyId) }, f));
    summary.walletables = walletables.length;
    const rows = await withActor(actor, async (c) => {
      for (const w of walletables) {
        await c.query(
          `INSERT INTO core.freee_walletables (company_id, freee_id, type, name, enabled) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (company_id, freee_id) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type, updated_at = now()
            WHERE core.freee_walletables.name IS DISTINCT FROM EXCLUDED.name OR core.freee_walletables.type IS DISTINCT FROM EXCLUDED.type`,
          [companyId, w.freeeId, w.type, w.name, enabledByDefault(w.type)],
        );
      }
      const r = await c.query<{ id: number; freee_id: number; type: WalletableType }>(
        `SELECT id, freee_id, type FROM core.freee_walletables WHERE company_id = $1 AND enabled ORDER BY id`,
        [companyId],
      );
      return r.rows;
    });

    const names = await loadStatementNames();
    const rules = await loadExpenseRules();
    const { startDate, endDate } = statementWindow(today, LOOKBACK_DAYS);
    for (const w of rows) {
      summary.read += 1;
      const side = entrySideFilter(w.type);
      for (let page = 0; ; page += 1) {
        if (page >= MAX_PAGES) throw new Error(`明細が多すぎます（口座 ${w.freee_id}）。`);
        if (page > 0 || summary.read > 1) await pause(300);
        const q: Record<string, string> = {
          company_id: String(companyId),
          walletable_type: w.type,
          walletable_id: String(w.freee_id),
          start_date: startDate,
          end_date: endDate,
          limit: String(PAGE),
          offset: String(page * PAGE),
        };
        if (side) q.entry_side = side;
        const m = mapWalletTxns(await freeeGet(accessToken, "/api/1/wallet_txns", q, f), w.type);
        summary.fetched += m.count;
        summary.skipped += m.skipped;
        // 銀行は、仕入先の名前・デビット・経費のルールのどれかに当たる出金だけ残す（振込の相手の名前を残さない）
        const keep = w.type === "bank_account" ? m.lines.filter((l) => keepBankLine(l.description, names, rules)) : m.lines;
        summary.notSupplier += m.lines.length - keep.length;
        summary.notSupplierAmount += m.lines.filter((l) => !keep.includes(l)).reduce((a, l) => a + l.amount, 0);
        await withActor(actor, async (c) => {
          for (const l of keep) {
            const r = await c.query<{ inserted: boolean }>(
              `INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               ON CONFLICT (walletable_id, freee_txn_id) DO UPDATE
                 SET txn_date = EXCLUDED.txn_date, entry_side = EXCLUDED.entry_side, amount = EXCLUDED.amount,
                     description = EXCLUDED.description, updated_at = now(),
                     -- freee で金額・向きが変わった明細は、照合をやり直す
                     match_status = CASE WHEN (core.statement_lines.amount, core.statement_lines.entry_side) IS DISTINCT FROM (EXCLUDED.amount, EXCLUDED.entry_side)
                                         THEN 'unmatched' ELSE core.statement_lines.match_status END,
                     purchase_id  = CASE WHEN (core.statement_lines.amount, core.statement_lines.entry_side) IS DISTINCT FROM (EXCLUDED.amount, EXCLUDED.entry_side)
                                         THEN NULL ELSE core.statement_lines.purchase_id END,
                     matched_by   = CASE WHEN (core.statement_lines.amount, core.statement_lines.entry_side) IS DISTINCT FROM (EXCLUDED.amount, EXCLUDED.entry_side)
                                         THEN NULL ELSE core.statement_lines.matched_by END,
                     matched_at   = CASE WHEN (core.statement_lines.amount, core.statement_lines.entry_side) IS DISTINCT FROM (EXCLUDED.amount, EXCLUDED.entry_side)
                                         THEN NULL ELSE core.statement_lines.matched_at END,
                     expense_category_id = CASE WHEN (core.statement_lines.amount, core.statement_lines.entry_side) IS DISTINCT FROM (EXCLUDED.amount, EXCLUDED.entry_side)
                                         THEN NULL ELSE core.statement_lines.expense_category_id END
               WHERE (core.statement_lines.txn_date, core.statement_lines.entry_side, core.statement_lines.amount, core.statement_lines.description)
                     IS DISTINCT FROM (EXCLUDED.txn_date, EXCLUDED.entry_side, EXCLUDED.amount, EXCLUDED.description)
               RETURNING (xmax = 0) AS inserted`,
              [w.id, w.type, l.freeeTxnId, l.txnDate, l.entrySide, l.amount, l.description],
            );
            if (r.rows[0]?.inserted) summary.inserted += 1;
            else if (r.rows[0]) summary.updated += 1;
          }
        });
        if (m.count < PAGE) break;
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : "不明なエラー";
    await finish(false, message, summary);
    return { ok: false, error: message };
  }
  summary.matched = await autoMatchStatements(actor);
  // 仕入れと結ばなかった出金に、経費のルールで区分を付ける
  summary.expenses = await applyExpenseRules(actor);
  await finish(true, null, summary);
  return { ok: true, summary };
}

export type WalletableView = { id: number; type: WalletableType; name: string; enabled: boolean; lines: number };

/** 今つないでいる事業所の口座 */
export async function listWalletables(): Promise<WalletableView[]> {
  return query<WalletableView>(
    `SELECT w.id, w.type, w.name, w.enabled, (SELECT count(*) FROM core.statement_lines s WHERE s.walletable_id = w.id)::int AS lines
       FROM core.freee_walletables w
      WHERE w.company_id = (SELECT company_id FROM core.freee_connections WHERE status <> 'disconnected')
      ORDER BY w.type, w.name, w.id`,
  );
}

/** 口座の明細を読むか（読まないにしても、もう読んだ明細は残す） */
export async function setWalletableEnabled(actorId: number, id: number, enabled: boolean): Promise<{ ok: boolean; message: string }> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query<{ name: string }>(`UPDATE core.freee_walletables SET enabled = $2, updated_at = now() WHERE id = $1 RETURNING name`, [id, enabled]),
  );
  if (r.rowCount !== 1) return { ok: false, message: "その口座はありません。" };
  return { ok: true, message: `${r.rows[0].name} の明細を${enabled ? "読みます" : "読まないようにしました"}。` };
}

export type StatementRow = {
  id: number;
  txnDate: string;
  account: string;
  accountType: WalletableType;
  entrySide: "income" | "expense";
  amount: number;
  description: string;
  matchStatus: "unmatched" | "matched" | "ignored" | "expense";
  purchaseId: number | null;
  /** 経費の区分（経費にしたとき） */
  expenseCategory: string | null;
  supplier: string | null;
  goodsStatus: string | null;
  paidSource: string | null;
};

/** 明細（新しい順）。口座と照合の状態で絞れる */
export async function listStatementLines(walletableId: number | null, status: StatementRow["matchStatus"] | null = null, limit = 300): Promise<StatementRow[]> {
  return query<StatementRow>(
    `SELECT s.id, s.txn_date AS "txnDate", w.name AS account, w.type AS "accountType", s.entry_side AS "entrySide",
            s.amount, s.description, s.match_status AS "matchStatus", s.purchase_id AS "purchaseId",
            su.name AS supplier, p.status AS "goodsStatus", p.paid_source AS "paidSource", k.name AS "expenseCategory"
       FROM core.statement_lines s JOIN core.freee_walletables w ON w.id = s.walletable_id
       LEFT JOIN core.purchases p ON p.id = s.purchase_id
       LEFT JOIN core.expense_categories k ON k.id = s.expense_category_id
       LEFT JOIN core.suppliers su ON su.id = p.supplier_id
      WHERE w.company_id = (SELECT company_id FROM core.freee_connections WHERE status <> 'disconnected')
        AND ($1::bigint IS NULL OR s.walletable_id = $1)
        AND ($2::text IS NULL OR s.match_status = $2)
      ORDER BY s.txn_date DESC, s.id DESC
      LIMIT $3`,
    [walletableId, status, limit],
  );
}

/** 最後に読めた時刻と、最後の失敗 */
export async function getStatementSyncHealth(): Promise<{ lastSuccessAt: Date | null; lastError: string | null }> {
  const [r] = await query<{ lastSuccessAt: Date | null; lastError: string | null; lastRunOk: boolean | null }>(
    `SELECT (SELECT max(finished_at) FROM core.integration_runs WHERE kind = $1 AND ok) AS "lastSuccessAt",
            (SELECT error FROM core.integration_runs WHERE kind = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1) AS "lastError",
            (SELECT ok FROM core.integration_runs WHERE kind = $1 AND finished_at IS NOT NULL ORDER BY finished_at DESC LIMIT 1) AS "lastRunOk"`,
    [KIND],
  );
  return { lastSuccessAt: r.lastSuccessAt, lastError: r.lastRunOk === false ? r.lastError : null };
}

const ALARM = "sync:freee-statements";
const SYSTEM = { kind: "system" } as const;

/** 毎日の読み込み。失敗したら代表に ToDo、次に読めたら閉じる（つなぎ直しが要る失敗は、トークン更新の ToDo が出る） */
export async function scheduledStatementSync(config: FreeeConfig, today: string, f: Fetch = fetch): Promise<StatementSyncResult> {
  const r = await syncFreeeStatements(config, SYSTEM, "scheduled", today, f);
  await withActor(SYSTEM, async (c) => {
    if (r.ok) {
      const alarm = await findOpenTask(c, "system", ALARM);
      if (alarm) await completeTask(c, SYSTEM, alarm.id, null, { recovered: true });
    } else if (!r.needsReauth) {
      await notifyOnce(
        c,
        ALARM,
        "freee から口座・カードの明細を読めませんでした",
        `明細の照合が止まります。「売上・入金」→「口座・カードの明細」の画面で、もう一度読んでみてください。エラー：${r.error}`,
        "ceo",
      );
    }
  });
  return r;
}
