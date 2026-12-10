"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";
import { disposeInternalPart } from "@/lib/internal-parts";
import { checkStocktakePart, closeStocktake, scanStocktake, startStocktake } from "@/lib/internal-stocktake";

// 自社用の部品の棚卸。最初に requireManager で「代表・管理者がログインしているか」を確かめる。

export type StocktakeState = { ok: boolean; message: string; at: number } | null;

export async function stocktakeAction(_prev: StocktakeState, formData: FormData): Promise<StocktakeState> {
  const viewer = await requireManager("/internal/stocktake");
  const uid = viewer.user.id;
  const op = formData.get("op");
  const id = Number(formData.get("id"));
  const r =
    op === "start"
      ? await startStocktake(uid)
      : op === "scan"
        ? await scanStocktake(uid, formData.get("code"))
        : op === "check"
          ? await checkStocktakePart(uid, id)
          : op === "close"
            ? await closeStocktake(uid)
            : op === "lost"
              ? await disposeInternalPart(uid, id, { kind: "scrapped", reason: "棚卸で見つからない（紛失）", disposedOn: todayJst() }, todayJst())
              : { ok: false as const, message: "操作がわかりません。" };
  if (r.ok) refresh();
  return { ...r, at: Date.now() };
}
