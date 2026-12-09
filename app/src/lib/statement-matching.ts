import "server-only";
import type { PoolClient } from "pg";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor, type Actor } from "@/lib/db";
import { completeTask, findOpenTask } from "@/lib/tasks";
import { autoMatches, findCandidates, MATCH_WINDOW_DAYS, parseStatementName, type MatchPurchase, type StatementName } from "@/lib/statement-match-calc";

// 口座・カードの明細と仕入れの照合（仕様書 F8）。決め方は statement-match-calc、ここは DB との出し入れ。
// 照合の状態を変えると、仕入れの支払いの状態は DB が決め直す（0032 refresh_purchase_payment）。

type Result = { ok: true; message: string } | { ok: false; message: string };

export async function loadStatementNames(c?: PoolClient): Promise<StatementName[]> {
  const sql = `SELECT supplier_id AS "supplierId", pattern FROM core.supplier_statement_names ORDER BY id`;
  return c ? (await c.query<StatementName>(sql)).rows : query<StatementName>(sql);
}

/** 照合を待っている仕入れ（取消でなく、明細で払い終わっていない）。日付は明細の幅に合わせて広めに */
async function openPurchases(c: PoolClient, from: string): Promise<MatchPurchase[]> {
  const r = await c.query<MatchPurchase>(
    `SELECT p.id, p.supplier_id AS "supplierId", p.ordered_on AS "orderedOn", p.total_amount AS total,
            coalesce((SELECT sum(s.amount) FROM core.statement_lines s WHERE s.purchase_id = p.id AND s.match_status = 'matched'), 0)::bigint AS matched
       FROM core.purchases p
      WHERE p.status <> 'cancelled' AND p.ordered_on >= $1::date - $2::int`,
    [from, MATCH_WINDOW_DAYS],
  );
  return r.rows;
}

/** 未照合の出金を、候補が1つだけのものから自動で結ぶ。読み込みのたびに呼ぶ */
export async function autoMatchStatements(actor: Actor): Promise<number> {
  return withActor(actor, async (c) => {
    const lines = await c.query<{ id: number; txnDate: string; amount: number; description: string }>(
      `SELECT id, txn_date AS "txnDate", amount, description FROM core.statement_lines
        WHERE match_status = 'unmatched' AND entry_side = 'expense' AND txn_date >= current_date - 180
        ORDER BY txn_date, id FOR UPDATE`,
    );
    if (lines.rows.length === 0) return 0;
    const from = lines.rows[0].txnDate;
    const pairs = autoMatches(lines.rows, await openPurchases(c, from), await loadStatementNames(c));
    for (const p of pairs) {
      await c.query(
        `UPDATE core.statement_lines SET match_status = 'matched', purchase_id = $2, matched_by = 'system', matched_at = now()
          WHERE id = $1 AND match_status = 'unmatched'`,
        [p.lineId, p.purchaseId],
      );
    }
    return pairs.length;
  });
}

export type StatementDetail = {
  id: number;
  txnDate: string;
  account: string;
  entrySide: "income" | "expense";
  amount: number;
  description: string;
  matchStatus: "unmatched" | "matched" | "ignored" | "expense";
  purchaseId: number | null;
  /** 経費の区分（経費にしたとき） */
  expenseCategory: string | null;
  matchedBy: "system" | "user" | null;
  matchedAt: Date | null;
};

export async function getStatementLine(id: number): Promise<StatementDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [r] = await query<StatementDetail>(
    `SELECT s.id, s.txn_date AS "txnDate", w.name AS account, s.entry_side AS "entrySide", s.amount, s.description,
            s.match_status AS "matchStatus", s.purchase_id AS "purchaseId", s.matched_by AS "matchedBy", s.matched_at AS "matchedAt",
            (SELECT k.name FROM core.expense_categories k WHERE k.id = s.expense_category_id) AS "expenseCategory"
       FROM core.statement_lines s JOIN core.freee_walletables w ON w.id = s.walletable_id
      WHERE s.id = $1`,
    [id],
  );
  return r ?? null;
}

export type CandidateView = {
  id: number;
  supplier: string;
  orderNo: string | null;
  orderedOn: string;
  total: number;
  remaining: number;
  exact: boolean;
};

/** 人が選ぶための候補（ぴったり → 一部の順） */
export async function statementCandidates(line: StatementDetail): Promise<{ suppliersKnown: boolean; candidates: CandidateView[] }> {
  if (line.entrySide !== "expense" || line.matchStatus !== "unmatched") return { suppliersKnown: false, candidates: [] };
  return withActor({ kind: "system" }, async (c) => {
    const purchases = await openPurchases(c, line.txnDate);
    const found = findCandidates(line, purchases, await loadStatementNames(c));
    const ids = [...found.exact, ...found.partial];
    if (ids.length === 0) return { suppliersKnown: found.suppliers.length > 0, candidates: [] };
    const r = await c.query<Omit<CandidateView, "remaining" | "exact">>(
      `SELECT p.id, s.name AS supplier, p.supplier_order_no AS "orderNo", p.ordered_on AS "orderedOn", p.total_amount AS total
         FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id WHERE p.id = ANY($1)`,
      [ids],
    );
    const candidates = ids.map((id) => {
      const p = r.rows.find((x) => x.id === id)!;
      const m = purchases.find((x) => x.id === id)!;
      return { ...p, remaining: m.total - m.matched, exact: found.exact.includes(id) };
    });
    return { suppliersKnown: found.suppliers.length > 0, candidates };
  });
}

/** 人が明細と仕入れを結ぶ */
export async function matchStatement(actorId: number, lineId: number, purchaseId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const l = await c.query<{ amount: number; entry_side: string; match_status: string }>(
      `SELECT amount, entry_side, match_status FROM core.statement_lines WHERE id = $1 FOR UPDATE`,
      [lineId],
    );
    const line = l.rows[0];
    if (!line) return { ok: false, message: "その明細はありません。" };
    if (line.entry_side !== "expense") return { ok: false, message: "返金・入金の明細は仕入れの支払いとして結べません。" };
    if (line.match_status !== "unmatched") return { ok: false, message: "この明細は、もう照合済みか対象外です。" };
    const p = await c.query<{ total: number; matched: number; status: string }>(
      `SELECT p.total_amount AS total, p.status,
              coalesce((SELECT sum(s.amount) FROM core.statement_lines s WHERE s.purchase_id = p.id AND s.match_status = 'matched'), 0)::bigint AS matched
         FROM core.purchases p WHERE p.id = $1 FOR UPDATE`,
      [purchaseId],
    );
    const pur = p.rows[0];
    if (!pur || pur.status === "cancelled") return { ok: false, message: "その仕入れはありません（取消は結べません）。" };
    if (line.amount > pur.total - pur.matched) {
      return { ok: false, message: `明細の額が、仕入れのまだ照合していない額（${pur.total - pur.matched}円）を超えます。` };
    }
    await c.query(
      `UPDATE core.statement_lines SET match_status = 'matched', purchase_id = $2, matched_by = 'user', matched_at = now() WHERE id = $1`,
      [lineId, purchaseId],
    );
    const done = line.amount === pur.total - pur.matched;
    return { ok: true, message: done ? "結びつけました。仕入れは支払い済み（明細と照合）になりました。" : "結びつけました（仕入れの残りの明細を待っています）。" };
  });
}

/** 照合・経費・対象外を取り消して未照合に戻す */
export async function unmatchStatement(actorId: number, lineId: number): Promise<Result> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query(
      `UPDATE core.statement_lines SET match_status = 'unmatched', purchase_id = NULL, expense_category_id = NULL,
              matched_by = NULL, matched_at = NULL
        WHERE id = $1 AND match_status <> 'unmatched'`,
      [lineId],
    ),
  );
  if (r.rowCount !== 1) return { ok: false, message: "未照合に戻せる明細ではありません。" };
  return { ok: true, message: "未照合に戻しました。" };
}

/** 仕入れでも経費でもない明細（口座の間の移しかえ・事業に関係ない支払い・返金など）を対象外にする */
export async function ignoreStatement(actorId: number, lineId: number): Promise<Result> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query(
      `UPDATE core.statement_lines SET match_status = 'ignored', matched_by = 'user', matched_at = now()
        WHERE id = $1 AND match_status = 'unmatched'`,
      [lineId],
    ),
  );
  if (r.rowCount !== 1) return { ok: false, message: "未照合の明細だけを対象外にできます。" };
  return { ok: true, message: "対象外にしました（仕入れにも経費にも数えません）。" };
}

// ---------- 仕入先の「明細に出る名前」 ----------

export async function listStatementNames(supplierId: number): Promise<{ id: number; pattern: string }[]> {
  return query(`SELECT id, pattern FROM core.supplier_statement_names WHERE supplier_id = $1 ORDER BY id`, [supplierId]);
}

export async function addStatementName(actorId: number, supplierId: number, raw: string): Promise<Result> {
  const v = parseStatementName(raw);
  if (!v.ok) return v;
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const dup = await c.query<{ name: string }>(
      `SELECT s.name FROM core.supplier_statement_names n JOIN core.suppliers s ON s.id = n.supplier_id WHERE n.pattern = $1`,
      [v.value],
    );
    if (dup.rows[0]) return { ok: false, message: `「${v.value}」は ${dup.rows[0].name} に登録されています。` };
    const s = await c.query(`SELECT 1 FROM core.suppliers WHERE id = $1`, [supplierId]);
    if (s.rowCount !== 1) return { ok: false, message: "その仕入先はありません。" };
    await c.query(`INSERT INTO core.supplier_statement_names (supplier_id, pattern) VALUES ($1, $2)`, [supplierId, v.value]);
    return { ok: true, message: `「${v.value}」を登録しました。次の明細の読み込みから照合に使います。` };
  });
}

export async function removeStatementName(actorId: number, id: number): Promise<Result> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query(`DELETE FROM core.supplier_statement_names WHERE id = $1`, [id]),
  );
  if (r.rowCount !== 1) return { ok: false, message: "その名前はありません。" };
  return { ok: true, message: "消しました。" };
}

// ---------- 未照合の明細の ToDo ----------

const UNMATCHED_ALARM = "statements:unmatched";
export const UNMATCHED_DAYS = 3;

/** 読んでから3日以上、未照合のまま残っている出金があれば ToDo（代表）を1つ出す。なくなれば閉じる。毎日呼ぶ */
export async function checkUnmatchedStatements(): Promise<number> {
  return withActor({ kind: "system" }, async (c) => {
    const r = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM core.statement_lines
        WHERE match_status = 'unmatched' AND entry_side = 'expense' AND fetched_at < now() - make_interval(days => $1)`,
      [UNMATCHED_DAYS],
    );
    const n = r.rows[0].n;
    if (n > 0) {
      await notifyOnce(
        c,
        UNMATCHED_ALARM,
        "照合していない口座・カードの明細があります",
        `${UNMATCHED_DAYS}日以上、仕入れとも経費とも結びついていない出金があります。「売上・入金」→「口座・カードの明細」の「未照合」で、仕入れと結ぶか、経費の区分を付けるか、対象外にしてください：/finance/statements?status=unmatched`,
        "ceo",
      );
    } else {
      const t = await findOpenTask(c, "system", UNMATCHED_ALARM);
      if (t) await completeTask(c, { kind: "system" }, t.id, null, { auto: true });
    }
    return n;
  });
}
