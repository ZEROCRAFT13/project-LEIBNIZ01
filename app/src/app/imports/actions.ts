"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requirePurchaser } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import {
  addImportCost,
  addPrepayment,
  confirmImportCost,
  createImportPurchase,
  parseImportInput,
  removeImportCost,
  setLineDuty,
} from "@/lib/imports";

// 輸入の買い付けと前払いの操作。最初に requirePurchaser で「代表・工場長がログインしているか」を確かめる。
// お金を動かすのではなく、払った・請求が来たことの記録（振込そのものは銀行で人が行う）。

export type ImportState = { ok: boolean; message: string; at: number } | null;
export type CreateImportState = { errors: string[]; at: number } | null;

function parseLines(raw: FormDataEntryValue | null): unknown {
  try {
    return JSON.parse(String(raw ?? "[]"));
  } catch {
    return [];
  }
}

/** 買い付けを登録して、その仕入れの画面へ */
export async function createImportAction(_prev: CreateImportState, formData: FormData): Promise<CreateImportState> {
  const viewer = await requirePurchaser("/imports/new");
  const parsed = parseImportInput(
    {
      supplierId: formData.get("supplierId"),
      orderNo: formData.get("orderNo"),
      orderedOn: formData.get("orderedOn"),
      lines: parseLines(formData.get("lines")),
    },
    todayJst(),
  );
  if (!parsed.ok) return { errors: parsed.errors, at: Date.now() };
  const r = await createImportPurchase(viewer.user.id, parsed.value);
  if (!r.ok) return { errors: [r.message], at: Date.now() };
  redirect(`/purchases/${r.id}?new=1`);
}

/** 代行業者への前払い（振り込んだ）を記録する */
export async function addPrepaymentAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  const viewer = await requirePurchaser("/imports");
  const r = await addPrepayment(
    viewer.user.id,
    {
      supplierId: String(formData.get("supplierId") ?? ""),
      paidOn: String(formData.get("paidOn") ?? ""),
      amount: String(formData.get("amount") ?? ""),
      note: String(formData.get("note") ?? ""),
    },
    todayJst(),
  );
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}

/** 買い付けの諸費用・関税・原価の確定 */
export async function importCostAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  const purchaseId = Number(formData.get("purchaseId"));
  const viewer = await requirePurchaser(Number.isSafeInteger(purchaseId) && purchaseId > 0 ? `/purchases/${purchaseId}` : "/imports");
  const op = formData.get("op");
  const r =
    op === "add"
      ? await addImportCost(viewer.user.id, purchaseId, String(formData.get("kind") ?? ""), String(formData.get("amount") ?? ""), String(formData.get("note") ?? ""))
      : op === "remove"
        ? await removeImportCost(viewer.user.id, Number(formData.get("lineId")))
        : op === "duty"
          ? await setLineDuty(viewer.user.id, Number(formData.get("lineId")), String(formData.get("duty") ?? ""))
          : op === "confirm"
            ? await confirmImportCost(viewer.user.id, purchaseId)
            : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
