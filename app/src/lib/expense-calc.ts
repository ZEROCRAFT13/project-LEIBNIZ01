// 経費の区分のルールと、銀行の出金をどれだけ残すかの決め方（管理会計。DB を使わないのでそのままテストできる）。
//   ・デビットの出金（摘要が「デビット」で始まる。うしろはお店の名前）は残す（相手はお店なので、人の名前は入らない）
//   ・振込・引き落としの出金は、仕入先の名前か、経費のルールに当たったものだけ残す
//     （振込の摘要には相手の名前が入る。人の名前はルールにしない＝残らない。ルール2。個人への支払いは手で入れる）
//   ・ルールは摘要に名前が含まれるかで当てる。2つ以上当たれば、長い（細かい）名前のほうを使う

import { normalizeStatementText, suppliersInDescription, type StatementName } from "@/lib/statement-match-calc";

export type ExpenseRule = { id: number; pattern: string; categoryId: number; categoryName: string };

/** デビットカードの出金か（例：「デビット1 744988 GOOGLE*W」「VISAデビット …」） */
export function isDebitDescription(description: string): boolean {
  return /^(?:VISA|JCB)?デビット/.test(normalizeStatementText(description));
}

/** 摘要に当たるルール（なければ null）。長い名前を優先する */
export function expenseRuleFor(description: string, rules: ExpenseRule[]): ExpenseRule | null {
  const d = normalizeStatementText(description);
  let best: ExpenseRule | null = null;
  for (const r of rules) {
    if (r.pattern && d.includes(r.pattern) && (!best || r.pattern.length > best.pattern.length)) best = r;
  }
  return best;
}

/** 銀行の出金を残すか（仕入先の名前・デビット・経費のルールのどれか）。カードの明細はすべて残すので、ここは銀行だけに使う */
export function keepBankLine(description: string, names: StatementName[], rules: ExpenseRule[]): boolean {
  return (
    suppliersInDescription(description, names).length > 0 || isDebitDescription(description) || expenseRuleFor(description, rules) !== null
  );
}

/**
 * 経費のルールで区分を付けてよいか。仕入先の名前が入っている明細は、仕入れの支払いの見込みなので付けない
 */
export function autoExpenseCategory(description: string, names: StatementName[], rules: ExpenseRule[]): number | null {
  if (suppliersInDescription(description, names).length > 0) return null;
  return expenseRuleFor(description, rules)?.categoryId ?? null;
}

/** ルールを作るときの名前の候補：デビットの「デビット1 744988 」を取った、お店の名前の部分 */
export function merchantPart(description: string): string {
  const s = description.normalize("NFKC").trim();
  const m = s.match(/^(?:VISA|JCB)?デビット\d*\s+\d+\s+(.+)$/i);
  return (m ? m[1] : s).trim().slice(0, 100);
}
