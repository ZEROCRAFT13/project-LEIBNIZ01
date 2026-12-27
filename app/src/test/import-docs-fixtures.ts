import JSZip from "jszip";

// 輸入の書類のテスト用。すべて作り物（番号・商品・金額とも架空）。並びと見出しだけ、本物の書類と同じにしている

type Cell = string | number | null;
const colName = (c: number): string => (c >= 26 ? colName(Math.floor(c / 26) - 1) : "") + String.fromCharCode(65 + (c % 26));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 1シートの .xlsx。文字は共有の文字列にする。merges は "A4:A5" の形 */
export async function makeXlsx(rows: Cell[][], merges: string[] = []): Promise<Uint8Array> {
  const strings: string[] = [];
  const body = rows
    .map((r, i) => {
      const cells = r.map((v, c) => {
        const ref = `${colName(c)}${i + 1}`;
        if (v === null) return `<c r="${ref}" s="1"/>`;
        return typeof v === "number" ? `<c r="${ref}"><v>${v}</v></c>` : `<c r="${ref}" t="s"><v>${strings.push(v) - 1}</v></c>`;
      });
      return `<row r="${i + 1}">${cells.join("")}</row>`;
    })
    .join("");
  const zip = new JSZip();
  zip.file("xl/workbook.xml", `<workbook><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<Relationships><Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
  zip.file("xl/sharedStrings.xml", `<sst>${strings.map((s) => `<si><t xml:space="preserve">${esc(s)}</t><rPh sb="0" eb="1"><t>フリガナ</t></rPh></si>`).join("")}</sst>`);
  zip.file("xl/worksheets/sheet1.xml", `<worksheet><sheetData>${body}</sheetData><mergeCells>${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells></worksheet>`);
  return zip.generateAsync({ type: "uint8array" });
}

/** 1シートの .xls（BIFF8）。最初の文字列は、途中で CONTINUE に切れる形にする */
export function makeXls(rows: Cell[][]): Uint8Array {
  const rec = (type: number, data: Buffer) => {
    const h = Buffer.alloc(4);
    h.writeUInt16LE(type, 0);
    h.writeUInt16LE(data.length, 2);
    return Buffer.concat([h, data]);
  };
  const u16 = (...n: number[]) => Buffer.from(new Uint16Array(n).buffer);
  const u32 = (...n: number[]) => Buffer.from(new Uint32Array(n).buffer);
  const strings = rows.flat().filter((v): v is string => typeof v === "string");
  const wide = (s: string) => Buffer.concat([u16(s.length), Buffer.from([1]), Buffer.from(s, "utf16le")]);
  const [first, ...others] = strings.map(wide);
  const sst = [rec(0xfc, Buffer.concat([u32(strings.length, strings.length), first.subarray(0, 7)])), rec(0x3c, Buffer.concat([Buffer.from([1]), first.subarray(7), ...others]))];
  const bof = (kind: number) => rec(0x809, Buffer.concat([u16(0x600, kind, 0, 0), u32(0, 0)]));
  let n = 0;
  const cells = rows.flatMap((r, i) =>
    r.flatMap((v, c) => {
      if (v === null) return [];
      if (typeof v === "string") return [rec(0xfd, Buffer.concat([u16(i, c, 0), u32(n++)]))];
      if (Number.isInteger(v)) return [rec(0x27e, Buffer.concat([u16(i, c, 0), u32(((v << 2) | 2) >>> 0)]))]; // 縮めた数
      const d = Buffer.alloc(8);
      d.writeDoubleLE(v);
      return [rec(0x203, Buffer.concat([u16(i, c, 0), d]))];
    }),
  );
  const sheetName = Buffer.concat([u32(0), u16(0), Buffer.from([7, 0]), Buffer.from("invoice")]);
  let book = Buffer.concat([bof(5), rec(0x85, sheetName), ...sst, rec(0x0a, Buffer.alloc(0)), bof(0x10), ...cells, rec(0x0a, Buffer.alloc(0))]);
  book = Buffer.concat([book, Buffer.alloc(Math.max(0, 4096 - book.length))]); // 小さい流れの置き場（ミニ）を使わない大きさにする
  const sectors = Math.ceil(book.length / 512);
  const [END, FAT] = [0xfffffffe, 0xfffffffd];
  const fat = new Uint32Array(128).fill(0xffffffff);
  [fat[0], fat[1]] = [FAT, END];
  for (let i = 0; i < sectors; i++) fat[2 + i] = i === sectors - 1 ? END : 3 + i;
  const entry = (name: string, type: number, start: number, size: number) => {
    const e = Buffer.alloc(128);
    e.write(name, 0, "utf16le");
    e.writeUInt16LE((name.length + 1) * 2, 64);
    e[66] = type;
    e.writeUInt32LE(start, 116);
    e.writeUInt32LE(size, 120);
    return e;
  };
  const head = Buffer.alloc(512, 0xff);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(head);
  head.fill(0, 8, 76);
  head.writeUInt16LE(9, 30);
  head.writeUInt16LE(6, 32);
  head.writeUInt32LE(1, 44);
  head.writeUInt32LE(1, 48);
  head.writeUInt32LE(4096, 56);
  head.writeUInt32LE(END, 60);
  head.writeUInt32LE(END, 68);
  head.writeUInt32LE(0, 76);
  const dir = Buffer.concat([entry("Root Entry", 5, END, 0), entry("Workbook", 2, 2, book.length), Buffer.alloc(256)]);
  return new Uint8Array(Buffer.concat([head, Buffer.from(fat.buffer), dir, book, Buffer.alloc(sectors * 512 - book.length)]));
}

const ORDER_HEAD = ["ステータス", "代行注文番号", "商品名", "任意名", "商品ID", "SKU", "規格", "数量(pcs)", "単価(元)", "決済商品代金(元)", "決済運賃(元)", "純支出(元)"];
const LEDGER_HEAD = ["日時", "取引番号", "関連ID", "種別", "取引理由", "取引内容", "入出金（元）", "預り金残高（元）"];
export const ORDERS: Cell[][] = [
  ORDER_HEAD,
  ["受領済み", "Y9-260101001", "测试机箱 海景房", "", "9-1", "9-1", "颜色分类:黑色", 10, 50, 400, 20, 420],
  ["受領済み", "Y9-260101002", "测试机箱风扇", "", "9-2", "9-2", "颜色:X黑", 4, 10, 90, 10, 42],
  ["受領済み", "Y9-260101002", "测试机箱风扇", "", "9-3", "9-3", "颜色:Y白", 1, 60, 90, 10, 42],
  ["受領済み", "Y9-260101003", "测试鼠标垫", "テストマウスパッド", "9-4", "9-4", "规格:黑", 30, 1, 60, 0, 60],
  ["受領済み", "Y9-260101004", "テストポーチ", "", "9-5", "9-5", "颜色:单层", 10, 3, 160, 0, 160],
  ["受領済み", "Y9-260101004", "テストポーチ", "", "9-6", "9-6", "颜色:双层", 10, 5, 160, 0, 160],
  ["受領済み", "Y9-260101005", "テストスタンド", "", "9-7", "9-7", "颜色:银", 5, 10, 50, 5, 55],
  ["キャンセル済み", "Y9-260101006", "测试机箱风扇", "", "9-2", "9-2", "颜色:X黑", 4, 10, 0, 0, 0],
];

/** [日時, 取引番号, 関連ID, 理由, 内容, 額（分）] を古い順に。残高は計算して付け、本物と同じ新しい順に並べる */
export function ledgerRows(txns: [string, string, string, string, string, number][]): Cell[][] {
  let bal = 0;
  const rows = txns.map(([at, no, ref, reason, note, fen]): Cell[] => [at, no, ref, fen > 0 ? "入金" : "出金", reason, note, fen / 100, (bal += fen) / 100]);
  return [LEDGER_HEAD, ...rows.reverse()];
}
const order = (day: string, n: number, goods: string, ship: string, fen: number): [string, string, string, string, string, number] => [
  `2026-01-${day} 10:00:00`,
  `Y9-D2601${day}00${n}`,
  `Y9-26010100${n}`,
  fen < 0 ? "注文代金" : "注文代金返金",
  `商品代金:${goods}元,中国国内送料:${ship}元,`,
  fen,
];
/** 入金 800元（1元＝20.5円）。払った額の合計は 877元なので、77元足りない */
export const TXNS: [string, string, string, string, string, number][] = [
  ["2026-01-05 09:00:00", "Y9-D260105001", "Y9-D1", "", "備考: 両替,1元 = 20.5 円", 80000],
  order("06", 1, "400.00", "20.00", -42000),
  order("07", 2, "90.00", "10.00", -10000),
  order("08", 3, "60.00", "0.00", -6000),
  order("09", 4, "160.00", "0.00", -16000),
  ["2026-01-12 10:00:00", "Y9-D260112001", "", "国際送料", "備考: OCS送料 26000000002 5KG 1箱 2026/1/11", -3000],
  ["2026-01-14 10:00:00", "Y9-D260114001", "RF1", "費用", "中国国内送料:0.00元,備考: ペレット費用10元", -1000],
  ["2026-01-15 10:00:00", "Y9-D260115001", "", "国際送料", "備考: 混載便送料 6000000001 1CBM 2026/01/13", -10000],
  order("16", 5, "50.00", "5.00", -5500),
  ["2026-01-20 10:00:00", "Y9-D260120001", "Y9-260101002", "注文代金返金", "商品代金:54.00元,中国国内送料:4.00元,備考: x", 5800],
];
export const PACKING: Cell[][] = [
  ["代购单号", "商品图片", "商品名", "规格", "数量（pcs）", "箱数", "提出单价（元）"],
  ["Y9-260101001", null, "测试机箱 海景房", "颜色分类:黑色", 10, "1～10", 50],
  [null, null, "测试机箱风扇", "颜色:X黑", 4, 11, 10], // 注文番号が空のことがある
  ["Y9-260101003-1", null, "测试鼠标垫", "规格:黑", 10, null, 2], // 分けて送ると -1 が付く。箱は上と結合
];
export const SEA: Cell[][] = [
  ["INVOICE"],
  ["Address：", "ダミー県ダミー市1-2-3"],
  ["Zip：", "0000000", "Tel：", "00000000000"],
  [6000000001],
  ["写真", "具体中文品名", "品名（英文/日文）", "箱数", "PCS", "单价CNY", "单价CNY", "箱数"],
  [null, "机箱", "PC case", 11, 10, 50, 500, "1～10"],
  [null, "散热器", "Cooler", null, 4, 10, 40, 11],
  [null, "鼠标垫", "mouse pad", null, 10, 2, 20, null],
  ["运费Freight"],
  ["MADE IN CHINA", null, "TOTAL", 11, 24, null, 560],
  [],
  ["箱号", "件数", "长", "宽", "高", "单件重量"],
  ["1~10", 10, 50, 40, 30, 6],
  [11, 1, 30, 30, 20, 3],
  ["总计", 11],
];
export const OCS: Cell[][] = [
  ["INVOICE テスト"],
  [null, null, null, "OCS NO:", "26000000002"],
  ["包裹件数", "物品内容(品名、原材料名、相应成分)", null, "物品数量", " 单价", "总价"],
  [1, "マウスパッド 鼠标垫", "ゴム", 20, 2, 40],
  [null, "子供服 儿童服装", "布", 10, 7, 70],
  [null, "子供服 儿童服装", "布", 10, 9, 90],
  ["Country Of Origin", null, null, null, "Total Value", 200],
];

/** 5つの書類。txns を変えると入出金明細だけ変わる */
export async function importFiles(txns = TXNS): Promise<{ name: string; bytes: Uint8Array }[]> {
  return [
    { name: "orders.xlsx", bytes: await makeXlsx(ORDERS) },
    { name: "ledger.xlsx", bytes: await makeXlsx(ledgerRows(txns)) },
    { name: "packing.xlsx", bytes: await makeXlsx(PACKING, ["F3:F4"]) },
    { name: "tw.xlsx", bytes: await makeXlsx(SEA, ["D6:D8", "H7:H8"]) },
    { name: "ocs.xls", bytes: makeXls(OCS) },
  ];
}
