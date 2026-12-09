// 部品の販売の金額（DB を使わない。ルール5：円の整数で、プログラムで計算する）。
//   1個の値段 = その時の原価（税抜の本体 ＋ 振り分けた諸費用）
//   小計 = 値段の合計（税抜）、消費税 = 小計 × 10%（円未満切り捨て）、請求額 = 小計 ＋ 消費税 ＋ 振込手数料（税なし）

export const PART_SALE_TAX_RATE_PCT = 10;
export const PART_SALE_MAX_FEE = 100_000;

export type SaleItemCost = { partItemId: number; costExclTax: number; allocCost: number };

export type SaleTotals = {
  items: { partItemId: number; cost: number; price: number }[];
  subtotal: number;
  tax: number;
  fee: number;
  total: number;
};

export function saleTotals(items: SaleItemCost[], fee: number): SaleTotals {
  const priced = items.map((i) => {
    const cost = i.costExclTax + i.allocCost;
    return { partItemId: i.partItemId, cost, price: cost };
  });
  const subtotal = priced.reduce((a, i) => a + i.price, 0);
  const tax = Math.floor((subtotal * PART_SALE_TAX_RATE_PCT) / 100);
  return { items: priced, subtotal, tax, fee, total: subtotal + tax + fee };
}

/** 振込手数料の入力（円の整数、0〜10万円） */
export function parseFee(raw: unknown): { ok: true; value: number } | { ok: false; message: string } {
  const s = typeof raw === "string" ? raw.normalize("NFKC").replace(/[,，円¥\s]/g, "") : "";
  if (s === "") return { ok: true, value: 0 };
  if (!/^\d{1,6}$/.test(s) || Number(s) > PART_SALE_MAX_FEE) return { ok: false, message: "振込手数料を円の整数で入れてください（10万円まで）。" };
  return { ok: true, value: Number(s) };
}
