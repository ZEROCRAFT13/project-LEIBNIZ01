"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import { closeMonth } from "@/lib/inventory";

export type CloseState = { ok: boolean; message: string; at: number } | null;

/** 終わった月を、今の評価で締める（ふつうは月の初めに自動で締まる） */
export async function closeMonthAction(_prev: CloseState, formData: FormData): Promise<CloseState> {
  const viewer = await requireFinance("/finance/inventory");
  const r = await closeMonth({ kind: "user", userId: viewer.user.id }, String(formData.get("month") ?? ""), todayJst());
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
