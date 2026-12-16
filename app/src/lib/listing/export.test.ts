// 出品台帳の在庫ファイルの書き出し（テスト用 DB とこの PC のフォルダ。テンプレートとデータはすべて作ったダミー）
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { confirmPriceColumn, exportFile, getTemplate, listExports, planExport, runExport, undoExport, uploadTemplate } from "@/lib/listing/export";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";
import { setPartEstCost } from "@/lib/listing/pricing";
import { setChildFeat } from "@/lib/listing/texts";
import { readTemplate } from "@/lib/listing/xlsx-core";

let owner = 0;
const FIELDS = ["feed_product_type", "item_sku", "brand_name", "item_name", "standard_price", "quantity", "main_image_url", "parent_child", "parent_sku", "relationship_type", "variation_theme", "update_delete", "bullet_point1", "bullet_point2", "product_description", "graphics_coprocessor"];
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const col = (i: number) => String.fromCharCode(65 + i);

/** Amazon の古い形式に似せた小さなテンプレート（1行目は種類、2行目は見出し、3行目は項目名） */
async function dummyTemplate(): Promise<Uint8Array> {
  const row = (r: number, vals: string[]) => `<row r="${r}">${vals.map((v, i) => `<c r="${col(i)}${r}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`).join("")}</row>`;
  const sheet = `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:P3"/><sheetData>${row(1, ["TemplateType=pc", "Version=2026"])}${row(2, FIELDS.map((f) => `見出し ${f}`))}${row(3, FIELDS)}</sheetData></worksheet>`;
  const zip = new JSZip();
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Template" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file("xl/worksheets/sheet1.xml", sheet);
  return zip.generateAsync({ type: "uint8array" });
}

beforeAll(async () => {
  process.env.ZB_STORAGE_DIR = await mkdtemp(join(tmpdir(), "zb-listing-export-"));
  delete process.env.ZB_STORAGE_BUCKET;
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const b = ledgerBackup({ prefix: "e", extraChild: true, seriesName: "ダミーE" });
  b.parts.push({ id: "es2", cat: "ssd", name: "2TB NVMe", title: "2TB NVMe", amazon: "2TB NVMe", code: "2T", cost: 18500, attrs: {} });
  const k4 = b.series[0].children.find((c) => c.id === "ek4")!;
  k4.sel.eaS = "es2";
  b.series[0].children = b.series[0].children.filter((c) => c.id !== "ek3");
  const r = parseLedgerBackup(JSON.stringify(b));
  if (!r.ok) throw new Error(r.message);
  await importLedger(owner, "e.json", r.data);
  // 単価のない OS と、特長
  const os = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE key = 'eos'`))[0].id;
  await setPartEstCost(owner, os, 14500);
  for (const k of ["ek1", "ek2", "ek4"]) {
    const [{ id }] = await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_children WHERE key = $1`, [k]);
    await setChildFeat(owner, id, "{グラボ}で快適");
  }
});
afterAll(async () => {
  await getPool().end();
});

describe("在庫ファイルの書き出し", () => {
  let seriesId = 0;
  it("テンプレートを読み込むと、列のルールと出品アクションの値ができる", async () => {
    const r = await uploadTemplate(owner, "dummy_template.xlsx", await dummyTemplate());
    expect(r.ok).toBe(true);
    const t = (await getTemplate())!;
    expect(t.info.columns.map((c) => c.field)).toEqual(FIELDS);
    expect(t.info.dataRow).toBe(4);
    const [s] = await query<{ strings: Record<string, string>; column_rules: { field: string; tpl: string }[] }>(`SELECT strings, column_rules FROM core.listing_settings`);
    expect(s.strings).toMatchObject({ create: "Update", update: "PartialUpdate", del: "Delete", parent: "parent", child: "child", rel: "variation" });
    const rule = (f: string) => s.column_rules.find((x) => x.field === f)?.tpl;
    expect([rule("item_sku"), rule("standard_price"), rule("update_delete"), rule("bullet_point1"), rule("main_image_url")]).toEqual(["{sku}", "{price}", "{action}", "{bullet.1}", "{img.MAIN}"]);
    seriesId = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_series WHERE key = 'es1'`))[0].id;
  });

  it("計画：売価の列を確かめるまで止める。新規は未登録の構成だけ", async () => {
    let p = (await planExport({ preset: "new", seriesIds: [seriesId] }))!;
    expect(p.blocks).toContain("売価を書き込む列の確認がまだです（下の「列のルール」で確かめてください）");
    await confirmPriceColumn(owner);
    p = (await planExport({ preset: "new", seriesIds: [seriesId] }))!;
    expect(p.blocks).toEqual([]);
    expect(p.rows.map((r) => `${r.kind}:${r.sku}:${r.action}`)).toEqual(["child:DM-5070:create", "child:DM-5060:create"]);
    expect(p.priced.map((x) => x.price)).toEqual([249801, 205800]);
    const k2 = p.rows[0];
    expect(Object.fromEntries(k2.cells)).toMatchObject({ item_sku: "DM-5070", update_delete: "Update", parent_child: "child", parent_sku: "DME-PARENT", relationship_type: "variation", standard_price: 249801, quantity: 5, bullet_point1: "【特長】RTX 5070で快適" });
  });

  it("書き出す：売価を確かめていなければ止め、確かめたら作って照合し、記録する", async () => {
    const p = (await planExport({ preset: "new", seriesIds: [seriesId] }))!;
    expect(await runExport(owner, { preset: "new", seriesIds: [seriesId], markLive: true }, null)).toMatchObject({ ok: false });
    const r = await runExport(owner, { preset: "new", seriesIds: [seriesId], markLive: true }, p.sig);
    expect(r.ok).toBe(true);
    const f = (await exportFile((r as { id: number }).id))!;
    const back = await readTemplate(JSZip, f.bytes, f.name);
    expect(back.existing).toHaveLength(2);
    const skuCol = back.columns.find((c: { field: string }) => c.field === "item_sku")!.c;
    expect(back.existing.map((e: { cells: Map<number, string> }) => e.cells.get(skuCol))).toEqual(["DM-5070", "DM-5060"]);
    // 記録：登録済み・SKU を固定・前回の要約
    const kids = await query<{ key: string; live: boolean; sku_auto: boolean; sku: string; price: number | null }>(
      `SELECT key, live, sku_auto, sku, (last->>'price')::int AS price FROM core.listing_children WHERE series_id = $1 ORDER BY key`,
      [seriesId],
    );
    expect(kids).toEqual([
      { key: "ek1", live: true, sku_auto: false, sku: "DMe-K1".replace("e", "E"), price: 189800 },
      { key: "ek2", live: true, sku_auto: false, sku: "DM-5070", price: 249801 },
      { key: "ek4", live: true, sku_auto: false, sku: "DM-5060", price: 205800 },
    ]);
    const [h] = await listExports();
    expect(h).toMatchObject({ preset: "new", row_count: 2, priced: 2, has_create: true });
    // もう新規の行はない
    expect((await planExport({ preset: "new", seriesIds: [seriesId] }))!.rows).toEqual([]);
  });

  it("登録を取り消すと未登録に戻る（ASIN のあるものはそのまま）", async () => {
    const [h] = await listExports();
    expect(await undoExport(owner, h.id)).toMatchObject({ ok: true, message: "2 件を未登録に戻しました。" });
    expect(await undoExport(owner, h.id)).toMatchObject({ ok: false });
    const p = (await planExport({ preset: "new", seriesIds: [seriesId] }))!;
    expect(p.rows).toHaveLength(2);
  });
});
