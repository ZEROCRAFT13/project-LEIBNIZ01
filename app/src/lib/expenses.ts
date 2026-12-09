import "server-only";
import type { PoolClient } from "pg";
import { query, withActor, type Actor } from "@/lib/db";
import { autoExpenseCategory, type ExpenseRule } from "@/lib/expense-calc";
import { loadStatementNames } from "@/lib/statement-matching";
import { parseStatementName } from "@/lib/statement-match-calc";

// 経費の区分とルール（管理会計）。決め方は expense-calc、ここは DB との出し入れ。
// 区分は消さずに「使わない」にする（過去の明細の区分が残るように）。

type Result = { ok: true; message: string } | { ok: false; message: string };

export type ExpenseCategory = { id: number; name: string; sortOrder: number; active: boolean; lines: number };

export async function listExpenseCategories(): Promise<ExpenseCategory[]> {
  return query<ExpenseCategory>(
    `SELECT c.id, c.name, c.sort_order AS "sortOrder", c.active,
            (SELECT count(*) FROM core.statement_lines s WHERE s.expense_category_id = c.id)::int AS lines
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
