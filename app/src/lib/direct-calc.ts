import { parseOrderInput, type FbmOrderInput, type Parsed } from "@/lib/fbm-calc";

// 直販の注文（仕様書 F16）の入力の確かめ。DB を使わないので、そのままテストできる。

/** 販売サイトの注文番号。全角・空白・頭の # を直し、大文字にそろえる */
export function normalizeDirectOrderNo(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[‐‑‒–—―ー−]/g, "-")
    .replace(/\s+/g, "")
    .replace(/^#/, "")
    .toUpperCase();
}

export const isDirectOrderNo = (v: string) => /^[0-9A-Z][0-9A-Z_-]{0,39}$/.test(v);

export function parseDirectOrderInput(raw: Record<string, unknown>, now: Date): Parsed<FbmOrderInput> {
  const orderNo = normalizeDirectOrderNo(typeof raw.orderNo === "string" ? raw.orderNo : "");
  return parseOrderInput(raw, now, orderNo, isDirectOrderNo(orderNo) ? null : "注文番号は、英数字とハイフンで40文字までです（例 1001、LX-1001）。");
}
