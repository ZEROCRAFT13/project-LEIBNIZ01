"use server";

import { refresh } from "next/cache";
import { requirePurchaser } from "@/lib/auth/session";
import { addManualStock, cancelManualStock, type StockResult } from "@/lib/manual-stock";

// 仕入れの記録がない部品を在庫に入れる。最初に requirePurchaser で「代表・工場長がログインしているか」を確かめる。

export type StockState = (StockResult & { at: number }) | null;

export async function manualStockAction(_prev: StockState, formData: FormData): Promise<StockState> {
  const viewer = await requirePurchaser("/purchases/stock");
  const cancelId = formData.get("cancelId");
  const r = cancelId === null ? await addManualStock(viewer.user.id, Object.fromEntries(formData)) : await cancelManualStock(viewer.user.id, Number(cancelId));
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
