import { buildSheet, SheetError, type Merge, type Sheet } from "@/lib/import-docs/sheet";

// 古い形の Excel（.xls、BIFF8）から、セルの文字と数だけを読む。OCS のインボイスがこの形で届くため。
//   入れ物（複合ファイル）から Workbook の流れを取り出し、レコードを順に読む。壊れたファイルは SheetError にする

const FREE = 0xfffffffa; // これ以上の番号は「終わり・空き」の印

/** 複合ファイルから Workbook の流れを取り出す */
function workbookStream(buf: DataView): Uint8Array {
  const all = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const size = 1 << buf.getUint16(30, true);
  const miniSize = 1 << buf.getUint16(32, true);
  const miniCutoff = buf.getUint32(56, true);
  if (size < 512 || size > 4096 || miniSize !== 64) throw new SheetError("この .xls は読めない形です。");
  const sector = (n: number) => {
    const at = (n + 1) * size;
    if (at + size > all.length) return new Uint8Array(size).fill(0); // 最後のセクターが途中で切れているファイルがある
    return all.subarray(at, at + size);
  };
  const u32 = (a: Uint8Array, i: number) => (a[i] | (a[i + 1] << 8) | (a[i + 2] << 16) | (a[i + 3] << 24)) >>> 0;
  // FAT（セクターのつながり）の場所：先頭に109個、足りなければ DIFAT
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) fatSectors.push(buf.getUint32(76 + i * 4, true));
  for (let s = buf.getUint32(68, true), k = 0; s < FREE && k < 1000; k++) {
    const d = sector(s);
    for (let i = 0; i < size - 4; i += 4) fatSectors.push(u32(d, i));
    s = u32(d, size - 4);
  }
  const fat: number[] = [];
  for (const s of fatSectors) if (s < FREE) for (let d = sector(s), i = 0; i < size; i += 4) fat.push(u32(d, i));
  const chain = (start: number, next: number[], read: (n: number) => Uint8Array): Uint8Array => {
    const parts: Uint8Array[] = [];
    for (let s = start; s < FREE; s = next[s] ?? FREE) {
      if (parts.length > next.length) throw new SheetError("この .xls は壊れています。");
      parts.push(read(s));
    }
    return new Uint8Array(Buffer.concat(parts));
  };
  const dir = chain(buf.getUint32(48, true), fat, sector);
  const entries = Array.from({ length: Math.floor(dir.length / 128) }, (_, i) => {
    const e = dir.subarray(i * 128, i * 128 + 128);
    const len = Math.max(0, Math.min(64, e[64] | (e[65] << 8)) - 2);
    return { name: Buffer.from(e.subarray(0, len)).toString("utf16le"), start: u32(e, 116), size: u32(e, 120) };
  });
  const wb = entries.find((e) => e.name === "Workbook");
  if (!wb) throw new SheetError("この .xls は読めない形です（Excel 97 より前の形か、壊れています）。");
  if (wb.size >= miniCutoff) return chain(wb.start, fat, sector).subarray(0, wb.size);
  const miniFatBytes = chain(buf.getUint32(60, true), fat, sector);
  const miniFat = Array.from({ length: miniFatBytes.length / 4 }, (_, i) => u32(miniFatBytes, i * 4));
  const mini = chain(entries[0].start, fat, sector);
  return chain(wb.start, miniFat, (n) => mini.subarray(n * 64, n * 64 + 64)).subarray(0, wb.size);
}

type Rec = { type: number; data: DataView };

function records(stream: Uint8Array): Rec[] {
  const v = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const out: Rec[] = [];
  for (let p = 0; p + 4 <= stream.length; ) {
    const len = v.getUint16(p + 2, true);
    if (p + 4 + len > stream.length) break;
    out.push({ type: v.getUint16(p, true), data: new DataView(stream.buffer, stream.byteOffset + p + 4, len) });
    p += 4 + len;
  }
  return out;
}

/** 共有の文字列（SST）。長い表は CONTINUE に続き、文字の途中で切れるときは、続きの先頭に文字の幅の印が付く */
function sharedStrings(parts: DataView[]): string[] {
  let part = 0;
  let pos = 8;
  const byte = () => {
    while (part < parts.length && pos >= parts[part].byteLength) {
      part++;
      pos = 0;
    }
    if (part >= parts.length) throw new SheetError("この .xls は壊れています。");
    return parts[part].getUint8(pos++);
  };
  const u16 = () => byte() | (byte() << 8);
  const total = parts[0].getUint32(4, true);
  const out: string[] = [];
  for (let i = 0; i < total; i++) {
    const n = u16();
    const flags = byte();
    const runs = flags & 8 ? u16() : 0;
    const ext = flags & 4 ? u16() + u16() * 65536 : 0;
    let wide = (flags & 1) === 1;
    let s = "";
    for (let k = 0; k < n; k++) {
      if (pos >= parts[part].byteLength) wide = (byte() & 1) === 1;
      s += String.fromCharCode(wide ? u16() : byte());
    }
    for (let k = 0; k < runs * 4 + ext; k++) byte();
    out.push(s);
  }
  return out;
}

/** 1つのレコードの中の文字列（長さは2バイト） */
function inlineString(d: DataView, at: number): string {
  const n = d.getUint16(at, true);
  const wide = (d.getUint8(at + 2) & 1) === 1;
  let s = "";
  for (let k = 0; k < n; k++) s += String.fromCharCode(wide ? d.getUint16(at + 3 + k * 2, true) : d.getUint8(at + 3 + k));
  return s;
}

/** 縮めた数（RK）。小数は 100 倍して整数にしてあることがある */
function rk(raw: number): number {
  let n: number;
  if (raw & 2) n = raw >> 2;
  else {
    const d = new DataView(new ArrayBuffer(8));
    d.setUint32(4, raw & 0xfffffffc, true);
    n = d.getFloat64(0, true);
  }
  return raw & 1 ? n / 100 : n;
}

export function readXls(bytes: Uint8Array): Sheet[] {
  try {
    return parse(bytes);
  } catch (e) {
    if (e instanceof RangeError) throw new SheetError("この .xls は壊れています。"); // 決まった長さより短いレコード
    throw e;
  }
}

function parse(bytes: Uint8Array): Sheet[] {
  const recs = records(workbookStream(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)));
  if (recs.some((r) => r.type === 0x2f)) throw new SheetError("パスワードの付いた .xls は読めません。");
  const names: string[] = [];
  let strings: string[] = [];
  const out: Sheet[] = [];
  let depth = 0;
  let cells: { r: number; c: number; v: string }[] = [];
  let merges: Merge[] = [];
  for (let i = 0; i < recs.length; i++) {
    const { type, data: d } = recs[i];
    const cell = (v: string, c = d.getUint16(2, true)) => cells.push({ r: d.getUint16(0, true), c, v });
    if (type === 0x809) {
      if (depth === 0 && d.getUint16(0, true) !== 0x600) throw new SheetError("この .xls は古すぎる形です。.xlsx で保存し直してください。");
      if (depth++ === 0) [cells, merges] = [[], []];
    } else if (type === 0x0a) {
      // 1つめの終わりは全体の情報。あとはシートが順に続く
      if (--depth === 0) out.push(buildSheet(names[out.length - 1] ?? "", cells, merges));
    } else if (depth !== 1) {
      continue; // シートの中のグラフなど
    } else if (type === 0x85) {
      const n = d.getUint8(6);
      const wide = (d.getUint8(7) & 1) === 1;
      names.push(Array.from({ length: n }, (_, k) => String.fromCharCode(wide ? d.getUint16(8 + k * 2, true) : d.getUint8(8 + k))).join(""));
    } else if (type === 0xfc) {
      const parts = [d];
      while (recs[i + 1]?.type === 0x3c) parts.push(recs[++i].data);
      strings = sharedStrings(parts);
    } else if (type === 0xfd) cell(strings[d.getUint32(6, true)] ?? "");
    else if (type === 0x204) cell(inlineString(d, 6));
    else if (type === 0x203) cell(String(d.getFloat64(6, true)));
    else if (type === 0x27e) cell(String(rk(d.getInt32(6, true))));
    else if (type === 0xbd) {
      const first = d.getUint16(2, true);
      for (let k = 0; 4 + k * 6 + 6 <= d.byteLength - 2; k++) cell(String(rk(d.getInt32(4 + k * 6 + 2, true))), first + k);
    } else if (type === 0x06) {
      // 式の結果：数ならそのまま。文字なら、すぐあとの STRING に入っている
      if (d.getUint16(12, true) !== 0xffff) cell(String(d.getFloat64(6, true)));
      else if (d.getUint8(6) === 0) {
        const next = recs.slice(i + 1, i + 4).find((r) => r.type === 0x207);
        if (next) cell(inlineString(next.data, 0));
      }
    } else if (type === 0xe5) {
      for (let k = 0; k < d.getUint16(0, true); k++) {
        const at = 2 + k * 8;
        merges.push({ r1: d.getUint16(at, true), r2: d.getUint16(at + 2, true), c1: d.getUint16(at + 4, true), c2: d.getUint16(at + 6, true) });
      }
    }
  }
  return out.slice(1); // 1つめは全体の情報なので捨てる
}
