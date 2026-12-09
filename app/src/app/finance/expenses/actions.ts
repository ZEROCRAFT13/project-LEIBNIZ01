"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import { addManualExpense, removeManualExpense } from "@/lib/expenses";
import { todayJst } from "@/lib/format";

// 手入力の経費。最初に requireFinance で「代表・管理がログインしているか」を確かめる。

export type ManualExpenseState = { ok: boolean; message: string; at: number } | null;

export async function manualExpenseAction(_prev: ManualExpenseState, formData: FormData): Promise<ManualExpenseState> {
  const viewer = await requireFinance("/finance/expenses");
  const r =
    formData.get("op") === "remove"
      ? await removeManualExpense(viewer.user.id, Number(formData.get("id")))
      : await addManualExpense(
          viewer.user.id,
          {
            spentOn: formData.get("spentOn"),
            categoryId: formData.get("categoryId"),
            amount: formData.get("amount"),
            memo: formData.get("memo"),
          },
          todayJst(),
        );
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
