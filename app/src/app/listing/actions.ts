"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import { importLedger } from "@/lib/listing/ledger-import";
import { applyLedgerSkus } from "@/lib/listing/ledger-skus";
import { setListingPartModels } from "@/lib/listing/part-models";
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

export type SimpleState = { ok: boolean; message: string; failed?: string[] } | null;

/** 子の構成から機種と構成表を作る・そろえる */
export async function applyLedgerSkusAction(): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const r = await applyLedgerSkus(viewer.user.id);
  refresh();
  return r;
}

/** 出品用の部品にひもづける型番を保存する */
export async function savePartModelsAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = Number(formData.get("partId"));
  if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "部品の指定が正しくありません。" };
  const ids = formData.getAll("model").map(Number);
  const r = await setListingPartModels(viewer.user.id, id, ids);
  if (r.ok) refresh();
  return r;
}
