"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";

// 出品台帳のバックアップ（JSON）を取り込む。代表・管理者だけ。

export type ImportState = { ok: boolean; message: string; notes: string[] } | null;

const MAX_BYTES = 20 * 1024 * 1024;

export async function importLedgerAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  const viewer = await requireManager("/listing");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "ファイルが選ばれていません。", notes: [] };
  if (file.size > MAX_BYTES) return { ok: false, message: "ファイルが大きすぎます（20MB まで）。", notes: [] };
  const parsed = parseLedgerBackup(await file.text());
  if (!parsed.ok) return { ok: false, message: parsed.message, notes: [] };
  const name = String(formData.get("fileName") ?? file.name).slice(0, 200);
  const { counts, notes } = await importLedger(viewer.user.id, name, parsed.data);
  refresh();
  return {
    ok: true,
    message: `取り込みました：シリーズ ${counts.series} 件・子の構成 ${counts.children} 件・パーツ ${counts.parts} 件${counts.removed > 0 ? `（バックアップにない子の構成 ${counts.removed} 件を消しました）` : ""}。`,
    notes,
  };
}
