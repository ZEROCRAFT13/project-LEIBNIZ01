import type { Sheet } from "@/lib/import-docs/sheet";

// 輸入代行（イーウーパスポート）の書類を、見出しの名前で見分けて読む。DB を使わない。
//   ・注文一覧（purchase_orders）、入出金明細、出荷リスト、インボイス（船便の TW・OCS）
//   ・元の金額は「分」（1元＝100分）の整数で持つ
//   ・インボイスの宛先（氏名・住所・電話・メール）は読み取らない。便の番号・商品の行・箱の表だけを取り出す（ルール2）

export type OrderLine = {
  /** 注文番号#商品ID。書類どうしを結ぶ鍵 */
  key: string;
  orderNo: string;
  cancelled: boolean;
  itemId: string;
  sku: string;
  name: string;
  /** 画面で付けた名前（任意名） */
  nickname: string;
  spec: string;
  qty: number;
  unitFen: number;
  /** 注文ごと：返金を引いた、払った額 */
  netFen: number;
};
export type LedgerEntry = {
  at: string;
  txnNo: string;
  ref: string;
  reason: string;
  note: string;
  /** 入金はプラス、出金はマイナス */
  fen: number;
  balanceFen: number;
  goodsFen: number | null;
  shipFen: number | null;
  /** 円から両替した入金の、1元あたりの円 × 10000 */
  rate: number | null;
};
export type PackingRow = { orderNo: string; name: string; spec: string; qty: number; unitFen: number; cartons: string };
export type InvoiceRow = { name: string; qty: number; unitFen: number; cartons: string };
export type Carton = { from: number; to: number; volumeMl: number; weightG: number };
export type Invoice = { shipNo: string; via: "sea" | "ocs"; rows: InvoiceRow[]; cartons: Carton[] };
export type ParsedDoc =
  | { kind: "orders"; lines: OrderLine[] }
  | { kind: "ledger"; entries: LedgerEntry[] }
  | { kind: "packing"; rows: PackingRow[] }
  | { kind: "invoice"; invoice: Invoice }
  | { kind: "unknown" };

export const docKindLabel = { orders: "注文一覧", ledger: "入出金明細", packing: "出荷リスト", invoice: "インボイス", unknown: "読めない書類" } as const;

export class DocError extends Error {}

const norm = (s: string | undefined) => (s ?? "").normalize("NFKC").replace(/\s+/g, "");
const text = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

/** 元の金額 → 分。書いていなければ null。小数は2けたまで（Excel の計算の誤差は丸める） */
export function toFen(raw: string | undefined): number | null {
  const v = norm(raw).replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?(e-?\d+)?$/i.test(v)) return null;
  const fen = Math.round(Number(v) * 100);
  return Number.isSafeInteger(fen) ? fen : null;
}

const toQty = (raw: string | undefined): number | null => {
  const v = norm(raw).replace(/,/g, "");
  return /^\d{1,6}(\.0+)?$/.test(v) && Number(v) > 0 ? Number(v) : null;
};

/** 見出しの行を探す。全部の見出しがある最初の行と、見出しごとの列（同じ見出しが2つあれば最初） */
function findHeader(rows: string[][], names: string[]): { row: number; col: (name: string) => number } | null {
  for (const [i, r] of rows.entries()) {
    const cells = r.map(norm);
    if (names.every((n) => cells.includes(n))) return { row: i, col: (name) => cells.indexOf(name) };
  }
  return null;
}

function parseOrders(rows: string[][]): OrderLine[] | null {
  const h = findHeader(rows, ["代行注文番号", "商品ID", "数量(pcs)", "単価(元)", "純支出(元)"]);
  if (!h) return null;
  const out: OrderLine[] = [];
  for (const [i, r] of rows.slice(h.row + 1).entries()) {
    const at = (name: string) => (h.col(name) < 0 ? "" : text(r[h.col(name)]));
    const orderNo = norm(at("代行注文番号"));
    const itemId = norm(at("商品ID"));
    if (!orderNo && !itemId) continue;
    const [qty, unitFen, netFen] = [toQty(at("数量(pcs)")), toFen(at("単価(元)")), toFen(at("純支出(元)"))];
    if (!orderNo || !itemId || qty === null || unitFen === null || unitFen < 0 || netFen === null) throw new DocError(`注文一覧の${h.row + 2 + i}行目が読めません。`);
    out.push({
      key: `${orderNo}#${itemId}`,
      orderNo,
      cancelled: at("ステータス").includes("キャンセル"),
      itemId,
      sku: at("SKU"),
      name: at("商品名"),
      nickname: at("任意名"),
      spec: at("規格"),
      qty,
      unitFen,
      netFen,
    });
  }
  return out;
}

function parseLedger(rows: string[][]): LedgerEntry[] | null {
  const h = findHeader(rows, ["日時", "取引番号", "種別", "取引内容", "入出金(元)", "預り金残高(元)"]);
  if (!h) return null;
  const out: LedgerEntry[] = [];
  for (const [i, r] of rows.slice(h.row + 1).entries()) {
    const at = (name: string) => (h.col(name) < 0 ? "" : text(r[h.col(name)]));
    if (!at("取引番号")) continue;
    const [fen, balanceFen] = [toFen(at("入出金(元)")), toFen(at("預り金残高(元)"))];
    if (fen === null || balanceFen === null || !/^\d{4}-\d{2}-\d{2} /.test(at("日時"))) throw new DocError(`入出金明細の${h.row + 2 + i}行目が読めません。`);
    const note = at("取引内容").normalize("NFKC");
    const part = (label: string) => toFen(new RegExp(`${label}:\\s*([\\d.,]+?)元`).exec(note)?.[1]);
    const rate = /1元\s*=\s*(\d+(?:\.\d{1,4})?)\s*円/.exec(note)?.[1];
    out.push({
      at: at("日時"),
      txnNo: norm(at("取引番号")),
      ref: norm(at("関連ID")),
      reason: at("取引理由"),
      note,
      fen,
      balanceFen,
      goodsFen: part("商品代金"),
      shipFen: part("中国国内送料"),
      rate: rate ? Math.round(Number(rate) * 10000) : null,
    });
  }
  return out;
}

function parsePacking(rows: string[][]): PackingRow[] | null {
  const h = findHeader(rows, ["代购单号", "商品名", "规格", "数量(pcs)", "箱数", "提出单价(元)"]);
  if (!h) return null;
  return rows.slice(h.row + 1).flatMap((r, i) => {
    const at = (name: string) => text(r[h.col(name)]);
    if (!at("商品名")) return [];
    const [qty, unitFen] = [toQty(at("数量(pcs)")), toFen(at("提出单价(元)"))];
    if (qty === null || unitFen === null) throw new DocError(`出荷リストの${h.row + 2 + i}行目が読めません。`);
    // 分けて送った注文には、番号の後ろに -1 などが付く
    return [{ orderNo: norm(at("代购单号")).replace(/^([^-]+-\d+)-\d+$/, "$1"), name: at("商品名"), spec: at("规格"), qty, unitFen, cartons: norm(at("箱数")) }];
  });
}

/** 箱番号の書き方（"4"・"11～30"）→ 範囲 */
export function cartonRange(raw: string): { from: number; to: number } | null {
  const m = /^(\d{1,4})(?:[~〜-](\d{1,4}))?$/.exec(norm(raw));
  if (!m) return null;
  const [from, to] = [Number(m[1]), Number(m[2] ?? m[1])];
  return from <= to ? { from, to } : null;
}

function parseCartons(rows: string[][]): Carton[] {
  const h = findHeader(rows, ["箱号", "长", "宽", "高"]);
  if (!h) return [];
  return rows.slice(h.row + 1).flatMap((r) => {
    const range = cartonRange(r[h.col("箱号")] ?? "");
    const [l, w, d] = ["长", "宽", "高"].map((n) => Number(norm(r[h.col(n)])));
    if (!range || !(l > 0 && w > 0 && d > 0)) return [];
    const kg = Number(norm(r[h.col("单件重量")])) || 0;
    return [{ ...range, volumeMl: Math.round(l * w * d), weightG: Math.round(kg * 1000) }];
  });
}

function invoiceRows(rows: string[][], start: number, col: { name: number; qty: number; unit: number; cartons: number }): InvoiceRow[] {
  const out: InvoiceRow[] = [];
  for (const r of rows.slice(start)) {
    const [qty, unitFen] = [toQty(r[col.qty]), toFen(r[col.unit])];
    if (!text(r[col.name]) || qty === null || unitFen === null) break; // 商品の行が終わった（送料・合計の行）
    out.push({ name: text(r[col.name]), qty, unitFen, cartons: col.cartons < 0 ? "" : norm(r[col.cartons]) });
  }
  return out;
}

function parseInvoice(rows: string[][]): Invoice | null {
  const sea = findHeader(rows, ["具体中文品名", "PCS", "单价CNY"]);
  if (sea) {
    const shipNo = rows.slice(0, sea.row).map((r) => norm(r[0])).find((v) => /^\d{8,12}$/.test(v));
    if (!shipNo) throw new DocError("船便のインボイスに、便の番号が見つかりません。");
    const cartons = rows[sea.row].map(norm).lastIndexOf("箱数"); // 左の「箱数」は全体の数、右の「箱数」が箱番号
    return {
      shipNo,
      via: "sea",
      rows: invoiceRows(rows, sea.row + 1, { name: sea.col("具体中文品名"), qty: sea.col("PCS"), unit: sea.col("单价CNY"), cartons: cartons > sea.col("PCS") ? cartons : -1 }),
      cartons: parseCartons(rows),
    };
  }
  const ocs = findHeader(rows, ["物品数量", "单价", "总价"]);
  if (!ocs) return null;
  const noRow = rows.find((r) => r.some((c) => /^OCSNO/i.test(norm(c))));
  const shipNo = noRow?.map(norm).find((v) => /^\d{8,14}$/.test(v));
  if (!shipNo) throw new DocError("OCS のインボイスに、OCS の番号が見つかりません。");
  const name = rows[ocs.row].findIndex((c) => norm(c).startsWith("物品内容"));
  return { shipNo, via: "ocs", rows: invoiceRows(rows, ocs.row + 1, { name, qty: ocs.col("物品数量"), unit: ocs.col("单价"), cartons: -1 }), cartons: [] };
}

/** 1つのファイル（のシートたち）が、どの書類かを見分けて読む */
export function parseDoc(sheets: Sheet[]): ParsedDoc {
  for (const { rows } of sheets) {
    const lines = parseOrders(rows);
    if (lines) return { kind: "orders", lines };
    const entries = parseLedger(rows);
    if (entries) return { kind: "ledger", entries };
    const packing = parsePacking(rows);
    if (packing) return { kind: "packing", rows: packing };
    const invoice = parseInvoice(rows);
    if (invoice) {
      if (invoice.rows.length === 0) throw new DocError("インボイスに商品の行が見つかりません。");
      return { kind: "invoice", invoice };
    }
  }
  return { kind: "unknown" };
}
