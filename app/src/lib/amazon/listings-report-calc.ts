// Amazon の出品詳細レポート（GET_MERCHANT_LISTINGS_ALL_DATA）を読む決め方。DB・通信を使わないので、そのままテストできる。
//   ・タブ区切り。日本のレポートは見出しが日本語のことも、英語のこともある。文字は UTF-8 か Shift_JIS
//   ・機種へのひもづけの提案：セラー SKU が機種のコードで始まっていれば、その機種（いちばん長く合うもの）

import { isSellerSku } from "@/lib/amazon/seller-sku";

export type ReportListing = {
  sellerSku: string;
  asin: string | null;
  itemName: string | null;
  fulfillment: "fba" | "fbm";
  status: string | null;
  price: number | null;
  quantity: number | null;
  openDate: string | null;
};

/** 文字を読む。UTF-8 として読めなければ Shift_JIS（日本のレポートに多い） */
export function decodeReport(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("shift_jis").decode(bytes);
  }
  return text.replace(/^﻿/, "");
}

// 見出しの言葉 → 項目（NFKC・小文字・空白と記号を除いて比べる）
const HEADERS: Record<string, keyof ReportListing | "productId" | "productIdType"> = {
  sellersku: "sellerSku",
  出品者sku: "sellerSku",
  asin1: "asin",
  asin: "asin",
  itemname: "itemName",
  商品名: "itemName",
  fulfillmentchannel: "fulfillment",
  フルフィルメントチャンネル: "fulfillment",
  フルフィルメントチャネル: "fulfillment",
  status: "status",
  ステータス: "status",
  price: "price",
  価格: "price",
  quantity: "quantity",
  数量: "quantity",
  在庫数: "quantity",
  opendate: "openDate",
  出品日: "openDate",
  productid: "productId",
  商品id: "productId",
  productidtype: "productIdType",
  商品idタイプ: "productIdType",
};
const norm = (h: string) => h.normalize("NFKC").toLowerCase().replace(/[\s\-_・:：()（）]/g, "");

const ASIN = /^[A-Z0-9]{10}$/;

/** レポートの中身を行にする。セラー SKU の形がちがう行は読まず、skipped に入れて画面で知らせる。重なりは後の行 */
export function parseListingsReport(text: string): { rows: ReportListing[]; skipped: { sellerSku: string; asin: string | null }[] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== "");
  if (lines.length === 0) return { rows: [], skipped: [] };
  const cols = lines[0].split("\t").map((h) => HEADERS[norm(h)] ?? null);
  if (!cols.includes("sellerSku")) return { rows: [], skipped: [] };
  const out = new Map<string, ReportListing>();
  const skipped: { sellerSku: string; asin: string | null }[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split("\t");
    const get = (k: string) => {
      const i = cols.indexOf(k as never);
      return i >= 0 ? (cells[i] ?? "").trim() : "";
    };
    const sellerSku = get("sellerSku");
    const asin1 = get("asin").toUpperCase();
    // ASIN の欄がないときは、商品 ID の種類が ASIN（1）なら商品 ID を使う
    const pid = get("productId").toUpperCase();
    const asin = ASIN.test(asin1) ? asin1 : get("productIdType") === "1" && ASIN.test(pid) ? pid : null;
    if (!isSellerSku(sellerSku)) {
      skipped.push({ sellerSku, asin });
      continue;
    }
    const ch = get("fulfillment").toUpperCase();
    const num = (v: string) => {
      const n = Number(v.replace(/[,￥¥\s]/g, ""));
      return v !== "" && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
    };
    out.set(sellerSku, {
      sellerSku,
      asin,
      itemName: get("itemName").slice(0, 500) || null,
      fulfillment: ch.startsWith("AMAZON") ? "fba" : "fbm",
      status: get("status").slice(0, 40) || null,
      price: num(get("price")),
      quantity: num(get("quantity")),
      openDate: get("openDate").slice(0, 40) || null,
    });
  }
  return { rows: [...out.values()], skipped };
}

/** 親（バリエーションのまとめ）らしい行：価格も数もない。親には広告を出せない */
export function likelyParent(r: Pick<ReportListing, "price" | "quantity" | "fulfillment">): boolean {
  return r.price === null && (r.quantity === null || r.quantity === 0) && r.fulfillment === "fbm";
}

/** ひもづける機種の提案：セラー SKU が機種のコードで始まり、次が終わりか区切り（- _ .）。いちばん長く合うもの */
export function suggestSku<T extends { id: number; code: string }>(sellerSku: string, skus: T[]): T | null {
  const s = sellerSku.toUpperCase();
  let best: T | null = null;
  for (const k of skus) {
    const c = k.code.toUpperCase();
    if (!c || !s.startsWith(c)) continue;
    const next = s.charAt(c.length);
    if (next !== "" && !"-_.".includes(next)) continue;
    if (!best || c.length > best.code.length) best = k;
  }
  return best;
}
