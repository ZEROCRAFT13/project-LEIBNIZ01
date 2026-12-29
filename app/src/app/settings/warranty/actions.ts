"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import { saveExtension } from "@/lib/warranty-settings";

export type WarrantyState = { ok: boolean; message: string } | null;

export async function saveExtensionAction(seriesId: number | null, n: string, unit: string): Promise<WarrantyState> {
  const viewer = await requireManager("/settings/warranty");
  if (seriesId !== null && !(Number.isSafeInteger(seriesId) && seriesId > 0)) return { ok: false, message: "そのシリーズはありません。" };
  const r = await saveExtension({ kind: "user", userId: viewer.user.id }, seriesId, n, unit);
  if (r.ok) refresh();
  return r;
}
