"use server";

import { refresh } from "next/cache";
import { requireFinance } from "@/lib/auth/session";
import { saveCompanyProfile } from "@/lib/company";

// 自社の情報（納品書・請求書に載せる）。最初に requireFinance で「代表・管理がログインしているか」を確かめる。

export type CompanyState = { ok: boolean; message: string; at: number } | null;

export async function saveCompanyAction(_prev: CompanyState, formData: FormData): Promise<CompanyState> {
  const viewer = await requireFinance("/settings/company");
  const input: Record<string, unknown> = {};
  for (const k of ["name", "representative", "postalCode", "address", "phone", "email", "invoiceRegNo", "bankAccount", "paymentTermsDays"]) input[k] = formData.get(k);
  const r = await saveCompanyProfile(viewer.user.id, input);
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
