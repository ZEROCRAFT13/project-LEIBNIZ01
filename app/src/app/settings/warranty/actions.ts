"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { customerLoginReady } from "@/lib/pii/customer-login";
import { saveExtension, saveOpenDate } from "@/lib/warranty-settings";

export type WarrantyState = { ok: boolean; message: string } | null;

export async function saveExtensionAction(seriesId: number | null, n: string, unit: string): Promise<WarrantyState> {
  const viewer = await requireManager("/settings/warranty");
  if (seriesId !== null && !(Number.isSafeInteger(seriesId) && seriesId > 0)) return { ok: false, message: "そのシリーズはありません。" };
  const r = await saveExtension({ kind: "user", userId: viewer.user.id }, seriesId, n, unit);
  if (r.ok) refresh();
  return r;
}

export async function saveOpenDateAction(day: string): Promise<WarrantyState> {
  const viewer = await requireManager("/settings/warranty");
  const r = await saveOpenDate({ kind: "user", userId: viewer.user.id }, day, await customerLoginReady(gmailConfigFromEnv()));
  if (r.ok) refresh();
  return r;
}
