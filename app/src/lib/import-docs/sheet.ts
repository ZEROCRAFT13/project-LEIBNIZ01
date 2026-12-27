import JSZip from "jszip";
import { readXls } from "@/lib/import-docs/xls";

// Excel ファイル（.xlsx・.xls）を、シートごとの「文字の表」にする。輸入の書類を読むためだけの小さな読み取り。
//   ・数は書いてあるままの文字にする（計算は読んだあとで行う）。式のセルは、保存されている結果を読む
//   ・結合したセルは、中のすべてのセルに左上の値を入れる（箱番号や注文番号がまとめて書いてあるため）
//   ・画像や書式は読まない

export type Merge = { r1: number; r2: number; c1: number; c2: number };
export type Sheet = { name: string; rows: string[][] };

export class SheetError extends Error {}

export const MAX_ROWS = 5000;
export const MAX_COLS = 200;
/** ふくらませたあとの大きさの上限（中身の小さい圧縮ファイルで、メモリを使い切らせないため） */
const MAX_XML = 20 * 1024 * 1024;

/** セルの値と結合の範囲から、文字の表を作る */
export function buildSheet(name: string, cells: Iterable<{ r: number; c: number; v: string }>, merges: Merge[]): Sheet {
  const rows: string[][] = [];
  const put = (r: number, c: number, v: string) => {
    if (r < 0 || c < 0 || r >= MAX_ROWS || c >= MAX_COLS) return;
    while (rows.length <= r) rows.push([]);
    while (rows[r].length <= c) rows[r].push("");
    rows[r][c] = v;
  };
  for (const { r, c, v } of cells) put(r, c, v.trim());
  for (const m of merges) {
    const v = rows[m.r1]?.[m.c1] ?? "";
    if (v === "") continue;
    for (let r = m.r1; r <= Math.min(m.r2, MAX_ROWS - 1); r++) for (let c = m.c1; c <= Math.min(m.c2, MAX_COLS - 1); c++) put(r, c, v);
  }
  return { name, rows };
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescapeXml = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (all, e: string) => {
    if (e[0] !== "#") return NAMED[e.toLowerCase()];
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** <t> の文字をつなぐ（ふりがな <rPh> は除く） */
const textOf = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => unescapeXml(m[1])).join("");

const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/** "AB12" → 行・列（0 から） */
function cellRef(ref: string): { r: number; c: number } | null {
  const m = /^([A-Z]{1,3})(\d{1,7})$/.exec(ref);
  if (!m) return null;
  return { r: Number(m[2]) - 1, c: [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1 };
}

async function readXlsx(bytes: Uint8Array): Promise<Sheet[]> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new SheetError("Excel ファイルとして開けませんでした。");
  }
  const xml = async (path: string): Promise<string | null> => {
    const f = zip.file(path);
    if (!f) return null;
    const size = (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    if (size > MAX_XML) throw new SheetError("Excel ファイルの中身が大きすぎます。");
    return f.async("string");
  };
  const book = await xml("xl/workbook.xml");
  const rels = await xml("xl/_rels/workbook.xml.rels");
  if (!book || !rels) throw new SheetError("Excel ファイルとして開けませんでした。");
  const target = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
  const strings = [...((await xml("xl/sharedStrings.xml")) ?? "").matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => textOf(m[1] ?? ""));
  const out: Sheet[] = [];
  for (const [tag] of book.matchAll(/<sheet\s[^>]*>/g)) {
    const t = target.get(attr(tag, "r:id"));
    const body = t ? await xml(t.startsWith("/") ? t.slice(1) : `xl/${t}`) : null;
    if (body === null) continue;
    const cells: { r: number; c: number; v: string }[] = [];
    for (const m of body.matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const at = cellRef(attr(` ${m[1]}`, "r") ?? "");
      if (!at || m[2] === undefined) continue;
      const type = attr(` ${m[1]}`, "t");
      const v = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(m[2])?.[1];
      const value = type === "inlineStr" ? textOf(m[2]) : v === undefined ? "" : type === "s" ? (strings[Number(v)] ?? "") : unescapeXml(v);
      if (value !== "") cells.push({ ...at, v: value });
    }
    const merges = [...body.matchAll(/<mergeCell\s[^>]*ref="([A-Z]+\d+):([A-Z]+\d+)"/g)].flatMap((m) => {
      const [a, b] = [cellRef(m[1]), cellRef(m[2])];
      return a && b ? [{ r1: a.r, r2: b.r, c1: a.c, c2: b.c }] : [];
    });
    out.push(buildSheet(unescapeXml(attr(tag, "name") ?? ""), cells, merges));
  }
  return out;
}

/** 中身を見て .xlsx か .xls かを決めて読む（拡張子は信じない） */
export async function readWorkbook(bytes: Uint8Array): Promise<Sheet[]> {
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return readXlsx(bytes);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return readXls(bytes);
  throw new SheetError("Excel ファイル（.xlsx・.xls）ではありません。");
}
