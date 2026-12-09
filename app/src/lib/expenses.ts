import "server-only";
import type { PoolClient } from "pg";
import { query, withActor, type Actor } from "@/lib/db";
import { autoExpenseCategory, type ExpenseRule } from "@/lib/expense-calc";
import { isDate } from "@/lib/purchase-calc";
import type { ExpenseItem } from "@/lib/sales-summary-calc";
import { loadStatementNames } from "@/lib/statement-matching";
import { parseStatementName } from "@/lib/statement-match-calc";

// 経費の区分とルール（管理会計）。決め方は expense-calc、ここは DB との出し入れ。
// 区分は消さずに「使わない」にする（過去の明細の区分が残るように）。

type Result = { ok: true; message: string } | { ok: false; message: string };

export type ExpenseCategory = { id: number; name: string; sortOrder: number; active: boolean; taxable: boolean; lines: number };

export async function listExpenseCategories(): Promise<ExpenseCategory[]> {
  return query<ExpenseCategory>(
    `SELECT c.id, c.name, c.sort_order AS "sortOrder", c.active, c.taxable,
            ((SELECT count(*) FROM core.statement_lines s WHERE s.expense_category_id = c.id)
             + (SELECT count(*) FROM core.manual_expenses m WHERE m.category_id = c.id)
             + (SELECT count(*) FROM core.internal_parts p WHERE p.expense_category_id = c.id AND p.returned_at IS NULL))::int AS lines
       FROM core.expense_categories c ORDER BY c.sort_order, c.id`,
  );
}

function parseCategoryName(raw: unknown): { ok: true; value: string } | { ok: false; message: string } {
  const v = typeof raw === "string" ? raw.normalize("NFKC").trim() : "";
  if (v.length < 1 || v.length > 30) return { ok: false, message: "区分の名前を1〜30文字で入れてください。" };
  return { ok: true, value: v };
}

export async function addExpenseCategory(actorId: number, raw: unknown): Promise<Result> {
  const v = parseCategoryName(raw);
  if (!v.ok) return v;
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query(
      `INSERT INTO core.expense_categories (name, sort_order)
       VALUES ($1, coalesce((SELECT max(sort_order) FROM core.expense_categories), 0) + 10)
       ON CONFLICT (name) DO NOTHING`,
      [v.value],
    );
    if (r.rowCount !== 1) return { ok: false, message: `「${v.value}」はもうあります。` };
    return { ok: true, message: `「${v.value}」を足しました。` };
  });
}

export async function renameExpenseCategory(actorId: number, id: number, raw: unknown): Promise<Result> {
  const v = parseCategoryName(raw);
  if (!v.ok) return v;
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const dup = await c.query(`SELECT 1 FROM core.expense_categories WHERE name = $1 AND id <> $2`, [v.value, id]);
    if (dup.rowCount) return { ok: false, message: `「${v.value}」はもうあります。` };
    const r = await c.query(`UPDATE core.expense_categories SET name = $2 WHERE id = $1`, [id, v.value]);
    if (r.rowCount !== 1) return { ok: false, message: "その区分はありません。" };
    return { ok: true, message: `名前を「${v.value}」にしました。` };
  });
}

/** 使う・使わない（使わない区分は、新しく付ける選択肢から外れる。付いている明細はそのまま） */
export async function setExpenseCategoryActive(actorId: number, id: number, active: boolean): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (!active) {
      const used = await c.query(`SELECT 1 FROM core.expense_rules WHERE category_id = $1`, [id]);
      if (used.rowCount) return { ok: false, message: "この区分を使うルールがあります。先にルールを消すか、別の区分に作り直してください。" };
    }
    const r = await c.query(`UPDATE core.expense_categories SET active = $2 WHERE id = $1`, [id, active]);
    if (r.rowCount !== 1) return { ok: false, message: "その区分はありません。" };
    return { ok: true, message: active ? "使うようにしました。" : "使わないようにしました。" };
  });
}

/** 払った額に消費税（10%）が入っているか（入っていれば、売上サマリーで税抜にして数える） */
export async function setExpenseCategoryTaxable(actorId: number, id: number, taxable: boolean): Promise<Result> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query(`UPDATE core.expense_categories SET taxable = $2 WHERE id = $1`, [id, taxable]),
  );
  if (r.rowCount !== 1) return { ok: false, message: "その区分はありません。" };
  return { ok: true, message: taxable ? "消費税を含む区分にしました（税抜にして数えます）。" : "消費税を含まない区分にしました（払った額のまま数えます）。" };
}

// ---------- ルール ----------

export async function loadExpenseRules(c?: PoolClient): Promise<ExpenseRule[]> {
  const sql = `SELECT r.id, r.pattern, r.category_id AS "categoryId", k.name AS "categoryName"
                 FROM core.expense_rules r JOIN core.expense_categories k ON k.id = r.category_id ORDER BY r.id`;
  return c ? (await c.query<ExpenseRule>(sql)).rows : query<ExpenseRule>(sql);
}

/** ルールを足し、まだ区分のない明細に当てる */
export async function addExpenseRule(actorId: number, raw: unknown, categoryId: number): Promise<Result> {
  const v = parseStatementName(typeof raw === "string" ? raw : "");
  if (!v.ok) return { ok: false, message: v.message.replace("明細に出る名前", "ルールの名前") };
  const r = await withActor({ kind: "user", userId: actorId }, async (c) => {
    const cat = await c.query<{ name: string }>(`SELECT name FROM core.expense_categories WHERE id = $1 AND active`, [categoryId]);
    if (!cat.rows[0]) return { ok: false as const, message: "その区分はありません（使わない区分は選べません）。" };
    const sup = await c.query<{ name: string }>(
      `SELECT s.name FROM core.supplier_statement_names n JOIN core.suppliers s ON s.id = n.supplier_id WHERE n.pattern = $1`,
      [v.value],
    );
    if (sup.rows[0]) return { ok: false as const, message: `「${v.value}」は仕入先 ${sup.rows[0].name} の明細に出る名前です。` };
    const ins = await c.query(`INSERT INTO core.expense_rules (pattern, category_id) VALUES ($1, $2) ON CONFLICT (pattern) DO NOTHING`, [
      v.value,
      categoryId,
    ]);
    if (ins.rowCount !== 1) return { ok: false as const, message: `「${v.value}」のルールはもうあります。` };
    const n = await applyExpenseRulesIn(c);
    return { ok: true as const, message: `「${v.value}」→ ${cat.rows[0].name} のルールを足しました。${n > 0 ? `まだ区分のない明細 ${n}件に付けました。` : ""}` };
  });
  return r;
}

export async function removeExpenseRule(actorId: number, id: number): Promise<Result> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) => c.query(`DELETE FROM core.expense_rules WHERE id = $1`, [id]));
  if (r.rowCount !== 1) return { ok: false, message: "そのルールはありません。" };
  return { ok: true, message: "ルールを消しました（もう付いている区分はそのままです）。" };
}

/** まだ仕入れとも経費とも結んでいない出金に、ルールで区分を付ける（仕入先の名前が入っているものは除く） */
async function applyExpenseRulesIn(c: PoolClient): Promise<number> {
  const rules = await loadExpenseRules(c);
  if (rules.length === 0) return 0;
  const names = await loadStatementNames(c);
  const lines = await c.query<{ id: number; description: string }>(
    `SELECT id, description FROM core.statement_lines
      WHERE match_status = 'unmatched' AND entry_side = 'expense' FOR UPDATE SKIP LOCKED`,
  );
  let n = 0;
  for (const l of lines.rows) {
    const cat = autoExpenseCategory(l.description, names, rules);
    if (cat === null) continue;
    await c.query(
      `UPDATE core.statement_lines SET match_status = 'expense', expense_category_id = $2, matched_by = 'system', matched_at = now()
        WHERE id = $1 AND match_status = 'unmatched'`,
      [l.id, cat],
    );
    n += 1;
  }
  return n;
}

/** 明細の読み込みのたびに、照合のあとで呼ぶ */
export async function applyExpenseRules(actor: Actor): Promise<number> {
  return withActor(actor, applyExpenseRulesIn);
}

/** 人が明細に経費の区分を付ける（未照合の出金だけ） */
export async function classifyStatement(actorId: number, lineId: number, categoryId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const cat = await c.query<{ name: string }>(`SELECT name FROM core.expense_categories WHERE id = $1 AND active`, [categoryId]);
    if (!cat.rows[0]) return { ok: false, message: "区分を選んでください。" };
    const r = await c.query(
      `UPDATE core.statement_lines SET match_status = 'expense', expense_category_id = $2, matched_by = 'user', matched_at = now()
        WHERE id = $1 AND match_status = 'unmatched' AND entry_side = 'expense'`,
      [lineId, categoryId],
    );
    if (r.rowCount !== 1) return { ok: false, message: "未照合の出金だけを経費にできます。" };
    return { ok: true, message: `経費（${cat.rows[0].name}）にしました。` };
  });
}

// ---------- 月ごとの経費（売上サマリーの「事業全体」と、経費の画面） ----------

/**
 * 月ごとの経費1件ずつ（口座の出金に区分を付けたもの ＋ 手入力 ＋ 自社用に払い出した部品）。税抜にするのは sales-summary-calc。
 * 払い出した部品の原価はもう税抜なので、消費税を含まない（taxable = false）として渡す
 */
export async function expenseItems(months: string[]): Promise<ExpenseItem[]> {
  if (months.length === 0) return [];
  return query<ExpenseItem>(
    `WITH e AS (
       SELECT to_char(s.txn_date, 'YYYY-MM') AS month, s.expense_category_id AS category_id, s.amount, NULL::boolean AS taxable
         FROM core.statement_lines s WHERE s.match_status = 'expense' AND to_char(s.txn_date, 'YYYY-MM') = ANY($1::text[])
       UNION ALL
       SELECT to_char(m.spent_on, 'YYYY-MM'), m.category_id, m.amount, NULL::boolean
         FROM core.manual_expenses m WHERE to_char(m.spent_on, 'YYYY-MM') = ANY($1::text[])
       UNION ALL
       SELECT to_char(p.issued_on, 'YYYY-MM'), p.expense_category_id, p.cost, false
         FROM core.internal_parts p WHERE p.returned_at IS NULL AND to_char(p.issued_on, 'YYYY-MM') = ANY($1::text[])
     )
     SELECT e.month, k.id AS "categoryId", k.name AS category, k.sort_order AS "sortOrder", coalesce(e.taxable, k.taxable) AS taxable, e.amount
       FROM e JOIN core.expense_categories k ON k.id = e.category_id
      ORDER BY e.month, k.sort_order, k.id`,
    [months],
  );
}

export type ExpenseEntry = {
  kind: "statement" | "manual" | "internal";
  id: number;
  date: string;
  category: string;
  amount: number;
  /** 明細の摘要か、手入力のメモか、払い出した部品と用途 */
  text: string;
};

/** その月の経費の一覧（日付の新しい順） */
export async function listMonthExpenses(month: string): Promise<ExpenseEntry[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return [];
  return query<ExpenseEntry>(
    `SELECT 'statement' AS kind, s.id, s.txn_date AS date, k.name AS category, s.amount, s.description AS text
       FROM core.statement_lines s JOIN core.expense_categories k ON k.id = s.expense_category_id
      WHERE s.match_status = 'expense' AND to_char(s.txn_date, 'YYYY-MM') = $1
     UNION ALL
     SELECT 'manual', m.id, m.spent_on, k.name, m.amount, m.memo
       FROM core.manual_expenses m JOIN core.expense_categories k ON k.id = m.category_id
      WHERE to_char(m.spent_on, 'YYYY-MM') = $1
     UNION ALL
     SELECT 'internal', p.id, p.issued_on, k.name, p.cost, pm.name || '（自社用：' || p.purpose || '）'
       FROM core.internal_parts p
       JOIN core.expense_categories k ON k.id = p.expense_category_id
       JOIN core.part_items i ON i.id = p.part_item_id
       JOIN core.part_models pm ON pm.id = i.part_model_id
      WHERE p.returned_at IS NULL AND to_char(p.issued_on, 'YYYY-MM') = $1
     ORDER BY date DESC, kind, id DESC`,
    [month],
  );
}

/** 手入力の経費を入れる。日付・区分・金額（円、税込で払った額）・メモ（人の名前は書かない） */
export async function addManualExpense(
  actorId: number,
  input: { spentOn: unknown; categoryId: unknown; amount: unknown; memo: unknown },
  today: string,
): Promise<Result> {
  const spentOn = typeof input.spentOn === "string" ? input.spentOn : "";
  if (!isDate(spentOn) || spentOn > today) return { ok: false, message: "日付を正しく入れてください（今日より先の日は入れられません）。" };
  const amountText = typeof input.amount === "string" ? input.amount.normalize("NFKC").replace(/[,，円¥\s]/g, "") : "";
  if (!/^\d{1,9}$/.test(amountText) || Number(amountText) <= 0 || Number(amountText) > 100_000_000) {
    return { ok: false, message: "金額を円の整数で入れてください（1億円まで）。" };
  }
  const memo = typeof input.memo === "string" ? input.memo.normalize("NFKC").trim() : "";
  if (memo.length > 200) return { ok: false, message: "メモは200文字までです。" };
  const categoryId = Number(input.categoryId);
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const cat = await c.query<{ name: string }>(`SELECT name FROM core.expense_categories WHERE id = $1 AND active`, [categoryId]);
    if (!cat.rows[0]) return { ok: false, message: "区分を選んでください。" };
    await c.query(
      `INSERT INTO core.manual_expenses (spent_on, category_id, amount, memo, created_by) VALUES ($1, $2, $3, $4, $5)`,
      [spentOn, categoryId, Number(amountText), memo, actorId],
    );
    return { ok: true, message: `${cat.rows[0].name} ${Number(amountText).toLocaleString("ja-JP")}円を入れました。` };
  });
}

export async function removeManualExpense(actorId: number, id: number): Promise<Result> {
  const r = await withActor({ kind: "user", userId: actorId }, (c) => c.query(`DELETE FROM core.manual_expenses WHERE id = $1`, [id]));
  if (r.rowCount !== 1) return { ok: false, message: "その経費はありません。" };
  return { ok: true, message: "消しました。" };
}
