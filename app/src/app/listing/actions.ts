"use server";

import { refresh } from "next/cache";
import { requireManager } from "@/lib/auth/session";
import { importLedger } from "@/lib/listing/ledger-import";
import { applyLedgerSkus } from "@/lib/listing/ledger-skus";
import { setListingPartModels } from "@/lib/listing/part-models";
import { ackChildPrice, fillSuggestedPrices, savePricingSettings, setChildPrice, setPartEstCost, restorePrices, setPricesByMargin } from "@/lib/listing/pricing";
import { parseSettingsInput } from "@/lib/listing/pricing-calc";
import { alignSkus, saveSeriesTemplates, setChildFeat } from "@/lib/listing/texts";
import { saveListingFile } from "@/lib/listing/files";
import { savePartImage, saveSeriesImageGen, saveSharedImageGen, setGenDefaults, setLogo, setPartPhoto } from "@/lib/listing/images";
import { confirmPriceColumn, runExport, saveColumnRule, undoExport, uploadTemplate, type Preset } from "@/lib/listing/export";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";
import { importNeedsConfirm } from "@/lib/listing/edit";

// 出品台帳のバックアップ（JSON）を取り込む。代表・管理者だけ。

export type ImportState = { ok: boolean; message: string; notes: string[] } | null;

const MAX_BYTES = 20 * 1024 * 1024;

export async function importLedgerAction(_prev: ImportState, formData: FormData): Promise<ImportState> {
  const viewer = await requireManager("/listing");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "ファイルが選ばれていません。", notes: [] };
  if (file.size > MAX_BYTES) return { ok: false, message: "ファイルが大きすぎます（20MB まで）。", notes: [] };
  // アプリで直したあとの取り込み直しは、上書きで消えるので確かめてから
  if ((await importNeedsConfirm()) && formData.get("overwrite") !== "yes")
    return { ok: false, message: "最後の取り込みのあと、アプリで台帳を直しています。取り込み直すと、その分が消えます。消してよければ「アプリで直した分を消して上書きする」に印を付けてください。", notes: [] };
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

const intOrNull = (v: FormDataEntryValue | null): number | null | "bad" => {
  const t = String(v ?? "").normalize("NFKC").replace(/[,\s円¥]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : "bad";
};
const idOf = (v: FormDataEntryValue | null) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** 子の構成の売価を決める */
export async function setPriceAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("childId"));
  const price = intOrNull(formData.get("price"));
  if (!id || price === "bad") return { ok: false, message: "売価は円の整数で入れてください。" };
  const r = await setChildPrice(viewer.user.id, id, price);
  if (r.ok) refresh();
  return r;
}

/** 赤字・急な値動きを確認した */
export async function ackPriceAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("childId"));
  const kind = formData.get("kind");
  if (!id || (kind !== "loss" && kind !== "jump")) return { ok: false, message: "指定が正しくありません。" };
  const r = await ackChildPrice(viewer.user.id, id, kind);
  if (r.ok) refresh();
  return r;
}

/** 売価が空の構成に提案の売価を入れる */
export async function fillSuggestedAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("seriesId"));
  if (!id) return { ok: false, message: "シリーズの指定が正しくありません。" };
  const r = await fillSuggestedPrices(viewer.user.id, id);
  if (r.ok) refresh();
  return r;
}

/** 売価の設定を保存する */
export async function saveSettingsAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("settings") ?? ""));
  } catch {
    return { ok: false, message: "設定が読めません。" };
  }
  const r = parseSettingsInput(raw);
  if (!r.ok) return r;
  await savePricingSettings(viewer.user.id, r.value);
  refresh();
  return { ok: true, message: "保存しました。" };
}

/** 出品用の部品の見込みの仕入単価を直す */
export async function setPartCostAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("partId"));
  const cost = intOrNull(formData.get("cost"));
  if (!id || cost === "bad") return { ok: false, message: "見込みの仕入単価は円の整数で入れてください。" };
  const r = await setPartEstCost(viewer.user.id, id, cost);
  if (r.ok) refresh();
  return r;
}

/** シリーズの型（タイトル・親のタイトル・SKU・説明文）を保存する */
export async function saveTemplatesAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("seriesId"));
  if (!id) return { ok: false, message: "シリーズの指定が正しくありません。" };
  const str = (k: string) => String(formData.get(k) ?? "");
  const r = await saveSeriesTemplates(viewer.user.id, id, {
    titleTpl: str("titleTpl"),
    parentTitleTpl: str("parentTitleTpl"),
    skuTpl: str("skuTpl").trim(),
    bullets: [0, 1, 2, 3, 4].map((i) => str(`bullet${i}`)),
    highlight: str("highlight"),
    body: str("body"),
  });
  if (r.ok) refresh();
  return r;
}

/** 構成ごとの {特長} を保存する */
export async function setFeatAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("childId"));
  if (!id) return { ok: false, message: "構成の指定が正しくありません。" };
  const r = await setChildFeat(viewer.user.id, id, String(formData.get("feat") ?? ""));
  if (r.ok) refresh();
  return r;
}

/** 型どおりの SKU を保存する */
export async function alignSkusAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("seriesId"));
  if (!id) return { ok: false, message: "シリーズの指定が正しくありません。" };
  const r = await alignSkus(viewer.user.id, id);
  if (r.ok) refresh();
  return r;
}

const GEN_KINDS = ["main", "hero", "cpu", "gpu", "spec"] as const;

/** 画面で描いた商品画像を保存する（1枚ずつ） */
export async function uploadGeneratedAction(formData: FormData): Promise<{ ok: boolean; message: string }> {
  const viewer = await requireManager("/listing");
  const file = formData.get("file");
  const kind = String(formData.get("kind") ?? "");
  if (!(file instanceof File) || !(GEN_KINDS as readonly string[]).includes(kind)) return { ok: false, message: "画像が送られていません。" };
  const r = await saveListingFile(viewer.user.id, { purpose: "product", kind: kind as (typeof GEN_KINDS)[number], name: String(formData.get("name") ?? ""), bytes: new Uint8Array(await file.arrayBuffer()) });
  return r.ok ? { ok: true, message: r.name } : r;
}

/** 手で作った商品画像を、割り当ての名前で保存する（ファイル名がその名前） */
export async function uploadManualAction(formData: FormData): Promise<{ ok: boolean; message: string }> {
  const viewer = await requireManager("/listing");
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, message: "画像が送られていません。" };
  const r = await saveListingFile(viewer.user.id, { purpose: "product", kind: "manual", name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) });
  return r.ok ? { ok: true, message: r.name } : r;
}

/** 画像を作る素材（写真・ロゴ）を上げる */
export async function uploadMaterialAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const files = formData.getAll("file").filter((f): f is File => f instanceof File && f.size > 0);
  const kind = formData.get("kind") === "logo" ? "logo" : "photo";
  if (files.length === 0) return { ok: false, message: "画像が選ばれていません。" };
  const bad: string[] = [];
  for (const f of files.slice(0, 20)) {
    const r = await saveListingFile(viewer.user.id, { purpose: "material", kind, label: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
    if (!r.ok) bad.push(`${f.name}：${r.message}`);
  }
  refresh();
  return bad.length ? { ok: false, message: bad.join("／") } : { ok: true, message: `${files.length} 枚を素材に上げました。` };
}

export async function setPartPhotoAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("partId"));
  if (!id) return { ok: false, message: "部品の指定が正しくありません。" };
  const r = await setPartPhoto(viewer.user.id, id, String(formData.get("photo") ?? ""));
  if (r.ok) refresh();
  return r;
}

export async function setLogoAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const which = formData.get("which") === "dark" ? "dark" : "light";
  const r = await setLogo(viewer.user.id, which, String(formData.get("ref") ?? ""));
  if (r.ok) refresh();
  return r;
}

export async function setGenDefaultsAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("seriesId"));
  if (!id) return { ok: false, message: "シリーズの指定が正しくありません。" };
  const r = await setGenDefaults(viewer.user.id, id);
  if (r.ok) refresh();
  return r;
}

const jsonOf = (v: FormDataEntryValue | null): unknown => {
  try {
    return JSON.parse(String(v ?? ""));
  } catch {
    return null;
  }
};

/** シリーズの画像の文言を保存する（入力は JSON。検証は imgtext-calc.ts） */
export async function saveSeriesImageGenAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("seriesId"));
  if (!id) return { ok: false, message: "シリーズの指定が正しくありません。" };
  const r = await saveSeriesImageGen(viewer.user.id, id, jsonOf(formData.get("data")));
  if (r.ok) refresh();
  return r;
}

/** 共通の画像の文言を保存する */
export async function saveSharedImageGenAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const r = await saveSharedImageGen(viewer.user.id, jsonOf(formData.get("data")));
  if (r.ok) refresh();
  return r;
}

/** 出品用の部品の画像の文言を保存する */
export async function savePartImageAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  const id = idOf(formData.get("partId"));
  if (!id) return { ok: false, message: "部品の指定が正しくありません。" };
  const r = await savePartImage(viewer.user.id, id, jsonOf(formData.get("data")));
  if (r.ok) refresh();
  return r;
}

/** 在庫ファイルのテンプレート（Excel）を読み込む */
export async function uploadTemplateAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing/export");
  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { ok: false, message: "ファイルが選ばれていません。" };
  if (file.size > 20 * 1024 * 1024) return { ok: false, message: "ファイルが大きすぎます（20MB まで）。" };
  const r = await uploadTemplate(viewer.user.id, file.name, new Uint8Array(await file.arrayBuffer()));
  if (r.ok) refresh();
  return r;
}

export async function confirmPriceColumnAction(): Promise<SimpleState> {
  const viewer = await requireManager("/listing/export");
  await confirmPriceColumn(viewer.user.id);
  refresh();
  return { ok: true, message: "売価を書き込む列を確かめました。" };
}

export async function saveColumnRuleAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing/export");
  const del = formData.get("delete") === "1";
  const r = await saveColumnRule(viewer.user.id, String(formData.get("field") ?? ""), del ? null : String(formData.get("tpl") ?? ""), String(formData.get("scope") ?? "both"), String(formData.get("kind") ?? "attr"));
  if (r.ok) refresh();
  return r;
}

const PRESETS_OK = ["new", "price", "regroup", "title", "desc", "image", "all"];

/** 在庫ファイルを書き出す（人が売価を確かめた要約 seen を一緒に送る） */
export async function runExportAction(_prev: (SimpleState & { id?: number }) | null, formData: FormData): Promise<(SimpleState & { id?: number }) | null> {
  const viewer = await requireManager("/listing/export");
  const preset = String(formData.get("preset") ?? "");
  if (!PRESETS_OK.includes(preset)) return { ok: false, message: "書き出す内容が正しくありません。" };
  const ids = String(formData.get("series") ?? "").split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  const r = await runExport(
    viewer.user.id,
    { preset: preset as Preset, seriesIds: ids.length ? ids : undefined, changedOnly: formData.get("changed") === "1", deletes: formData.get("del") === "1", markLive: formData.get("markLive") === "1" },
    String(formData.get("seen") ?? "") || null,
  );
  if (r.ok) refresh();
  return r;
}

export async function undoExportAction(_prev: SimpleState, formData: FormData): Promise<SimpleState> {
  const viewer = await requireManager("/listing/export");
  const id = idOf(formData.get("exportId"));
  if (!id) return { ok: false, message: "指定が正しくありません。" };
  const r = await undoExport(viewer.user.id, id);
  if (r.ok) refresh();
  return r;
}

/** 利益率を選んで売価をまとめて入れ直す（childIds が空ならシリーズの出品する構成すべて） */
export async function marginPricesAction(seriesId: number, pct: number, childIds: number[] | null): Promise<SimpleState & { before?: { id: number; price: number | null }[] }> {
  const viewer = await requireManager("/listing");
  if (!Number.isSafeInteger(seriesId) || seriesId <= 0) return { ok: false, message: "シリーズの指定が正しくありません。" };
  const ids = childIds === null ? null : childIds.filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 500);
  const r = await setPricesByMargin(viewer.user.id, seriesId, pct, ids);
  if (r.ok) refresh();
  return r;
}

/** まとめて変えた売価を元に戻す */
export async function restorePricesAction(seriesId: number, before: unknown): Promise<SimpleState> {
  const viewer = await requireManager("/listing");
  if (!Number.isSafeInteger(seriesId) || seriesId <= 0) return { ok: false, message: "シリーズの指定が正しくありません。" };
  const r = await restorePrices(viewer.user.id, seriesId, before);
  if (r.ok) refresh();
  return r;
}
