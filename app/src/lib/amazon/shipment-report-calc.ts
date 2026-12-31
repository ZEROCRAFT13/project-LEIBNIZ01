// FBA の出荷レポート（GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA）を読む決め方（仕様書 F4）。DB・通信を使わない。
//   ・タブ区切り。使うのは注文番号・セラー SKU・発送した時刻・数だけ。配送先（市区町村・郵便番号）と金額の欄は読まない
//   ・月ごと（日本時間）に頼む。今月は6時間おき、終わった月は、締まったあとに1回取れたら終わり

import { isSellerSku } from "@/lib/amazon/seller-sku";

export type FbaShipment = { orderNo: string; sellerSku: string; shippedAt: Date; qty: number };

const COLUMNS = ["shipment-date", "sku", "quantity", "amazon-order-id"] as const;
/** 時差のない時刻は、日付が1日ずれるおそれがあるので読まない */
const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

/** 見出しに要る欄がなければ null（形が変わったおそれがあるので、0件とは分ける） */
export function parseShipmentReport(text: string): { rows: FbaShipment[]; skipped: number } | null {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  const cells = (line: string) => line.split("\t").map((c) => c.trim().replace(/^"(.*)"$/, "$1"));
  const head = cells(lines[0] ?? "").map((h) => h.toLowerCase());
  const [date, sku, quantity, order] = COLUMNS.map((c) => head.indexOf(c));
  if ([date, sku, quantity, order].includes(-1)) return null;

  const byKey = new Map<string, FbaShipment>();
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const c = cells(line);
    const orderNo = c[order] ?? "";
    const sellerSku = c[sku] ?? "";
    const shippedAt = new Date(WITH_OFFSET.test(c[date] ?? "") ? c[date] : NaN);
    const qty = Number(c[quantity] || NaN);
    if (!/^\d{3}-\d{7}-\d{7}$/.test(orderNo) || !isSellerSku(sellerSku) || Number.isNaN(shippedAt.getTime()) || !Number.isInteger(qty) || qty <= 0) {
      skipped += 1;
      continue;
    }
    // 同じ注文・商品・時刻の行（箱が分かれたもの）は足す
    const key = `${orderNo}\t${sellerSku}\t${shippedAt.getTime()}`;
    const same = byKey.get(key);
    if (same) same.qty += qty;
    else byKey.set(key, { orderNo, sellerSku, shippedAt, qty });
  }
  return { rows: [...byKey.values()], skipped };
}

/** "2026-12-01" の n か月前の1日 */
function monthsBefore(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 - n, 1)).toISOString().slice(0, 10);
}

/** その月（日本時間）を頼む期間。今月は、今までの分 */
export function shipmentReportRange(month: string, now: Date) {
  const end = new Date(`${monthsBefore(month, -1)}T00:00:00+09:00`).getTime() - 1000;
  return { dataStartTime: `${month}T00:00:00+09:00`, dataEndTime: new Date(Math.min(end, now.getTime())).toISOString() };
}

export type ShipmentRequest = { month: string; status: "pending" | "done" | "failed"; requestedAt: Date };

/** 今月を取り直す間隔。届いてすぐ登録するお客様のために、1日より短くする */
export const REFRESH_HOURS = 6;
/** レポートに出るまで数時間かかるので、終わった月は、月が変わって2日たってから取ったもので締める */
const CLOSE_DAYS = 2;
/** 保証の基本が1年なので、はじめに13か月前まで取る */
const BACK_MONTHS = 13;

/** 次に頼む月（その月の1日）。今月を先に、そのあと、まだ締まっていない月を新しい順に。なければ null */
export function nextShipmentMonth(today: string, now: Date, requests: ShipmentRequest[]): string | null {
  const current = `${today.slice(0, 7)}-01`;
  const recent = (r: ShipmentRequest, hours: number) => now.getTime() - r.requestedAt.getTime() < hours * 3_600_000;
  for (let i = 0; i <= BACK_MONTHS; i++) {
    const month = monthsBefore(current, i);
    const closesAt = new Date(`${monthsBefore(month, -1)}T00:00:00+09:00`).getTime() + CLOSE_DAYS * 86_400_000;
    const mine = requests.filter((r) => r.month === month);
    if (mine.some((r) => r.status === "done" && r.requestedAt.getTime() >= closesAt)) continue;
    // 締まる前の月は6時間おき。失敗した月は、1日おいてやり直す
    if (mine.some((r) => recent(r, r.status === "failed" ? 24 : REFRESH_HOURS))) continue;
    return month;
  }
  return null;
}
