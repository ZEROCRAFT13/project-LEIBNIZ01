"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import {
  addExpenseCategory,
  addExpenseRule,
  removeExpenseRule,
  renameExpenseCategory,
  setExpenseCategoryActive,
  setExpenseCategoryTaxable,
} from "@/lib/expenses";

// 経費の区分とルールの設定。最初に requireFinance で「代表・管理がログインしているか」を確かめる。

export type ExpenseSettingState = { ok: boolean; message: string; at: number } | null;

export async function expenseCategoryAction(_prev: ExpenseSettingState, formData: FormData): Promise<ExpenseSettingState> {
  const viewer = await requireFinance("/settings/expenses");
  const op = formData.get("op");
  const id = Number(formData.get("id"));
  const r =
    op === "add"
      ? await addExpenseCategory(viewer.user.id, formData.get("name"))
      : op === "rename"
        ? await renameExpenseCategory(viewer.user.id, id, formData.get("name"))
        : op === "active"
          ? await setExpenseCategoryActive(viewer.user.id, id, formData.get("active") === "1")
          : op === "taxable"
            ? await setExpenseCategoryTaxable(viewer.user.id, id, formData.get("taxable") === "1")
            : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}

export async function expenseRuleAction(_prev: ExpenseSettingState, formData: FormData): Promise<ExpenseSettingState> {
  const viewer = await requireFinance("/settings/expenses");
  const op = formData.get("op");
  const r =
    op === "add"
      ? await addExpenseRule(viewer.user.id, formData.get("pattern"), Number(formData.get("categoryId")))
      : op === "remove"
        ? await removeExpenseRule(viewer.user.id, Number(formData.get("id")))
        : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
