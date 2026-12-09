"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { requireFinance } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import {
  addSaleItemByCode,
  addSaleItemsByModel,
  cancelPartSale,
  confirmPartSale,
  createPartSale,
  discardDraftSale,
  removeSaleItem,
  setPartSalePaid,
  updateDraftSale,
} from "@/lib/part-sales";

// 部品の販売の操作。最初に requireFinance で「代表・管理がログインしているか」を確かめる。

export type PartSaleState = { ok: boolean; message: string; at: number } | null;

export async function createPartSaleAction(_prev: PartSaleState, formData: FormData): Promise<PartSaleState> {
  const viewer = await requireFinance("/finance/part-sales");
  const r = await createPartSale(
    viewer.user.id,
    { partnerId: formData.get("partnerId"), soldOn: formData.get("soldOn"), fee: formData.get("fee"), memo: formData.get("memo") },
    todayJst(),
  );
  if (!r.ok) return { ok: false, message: r.message, at: Date.now() };
  redirect(`/finance/part-sales/${r.id}`);
}

export async function partSaleAction(_prev: PartSaleState, formData: FormData): Promise<PartSaleState> {
  const saleId = Number(formData.get("saleId"));
  const viewer = await requireFinance(Number.isSafeInteger(saleId) && saleId > 0 ? `/finance/part-sales/${saleId}` : "/finance/part-sales");
  const uid = viewer.user.id;
  const op = formData.get("op");
  if (op === "discard") {
    const r = await discardDraftSale(uid, saleId);
    if (!r.ok) return { ...r, at: Date.now() };
    redirect("/finance/part-sales");
  }
  const r =
    op === "scan"
      ? await addSaleItemByCode(uid, saleId, formData.get("code"))
      : op === "model"
        ? await addSaleItemsByModel(uid, saleId, Number(formData.get("partModelId")), formData.get("qty"))
        : op === "remove"
          ? await removeSaleItem(uid, saleId, Number(formData.get("itemId")))
          : op === "update"
            ? await updateDraftSale(uid, saleId, { fee: formData.get("fee"), memo: formData.get("memo") })
            : op === "confirm"
              ? await confirmPartSale(uid, saleId)
              : op === "cancel"
                ? await cancelPartSale(uid, saleId)
                : op === "paid"
                  ? await setPartSalePaid(uid, saleId, String(formData.get("paidOn") ?? ""), todayJst())
                  : op === "unpaid"
                    ? await setPartSalePaid(uid, saleId, null, todayJst())
                    : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
