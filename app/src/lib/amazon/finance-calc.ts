import type { FinanceBreakdown, FinanceMoney, FinanceMoneyV0, FinanceTransaction, FinancialEventGroup } from "@/lib/amazon/sp-api";
import { jstDate } from "@/lib/amazon/orders-map";

// Amazon の入金と取引を、DB に入れる形にする（DB を使わない計算だけ。ルール5：金額は円の整数にしてプログラムで足す）。
//   取引の金額の内訳（breakdowns）は木の形で来る。いちばん下の行（葉）を1行ずつ残し、名前から区分を決める。
//   子の合計が親と合わないときは、残りを親の名前で1行足す。内訳がない・足りないときは「（内訳なし）」の行で埋める。
//   → どの取引も「内訳の合計 = 取引の金額」になる（DB でも確かめる）。
//   区分の決め方は名前のことばで見る（Amazon は内訳の名前の一覧を決めていないため）。決まらないものは other にして、
//   画面に名前ごとの合計を出す（見つけたら区分のことばを足す）。

export const FINANCE_CATEGORIES = [
  "sales",
  "promotion",
  "tax",
  "refund",
  "amazon_fees",
  "fba_fees",
  "ads",
  "other",
  "transfer",
] as const;
export type FinanceCategory = (typeof FINANCE_CATEGORIES)[number];

export const FINANCE_CATEGORY_LABELS: Record<FinanceCategory, string> = {
  sales: "売上（商品代金・送料）",
  promotion: "割引・クーポン",
  tax: "消費税",
  refund: "返金",
  amazon_fees: "Amazon 手数料",
  fba_fees: "FBA 手数料",
  ads: "広告費",
  other: "その他",
  transfer: "振込・振替",
};

/** 円の整数にする。円でない・数でない・1円未満があるものは null */
export function yenOf(m: FinanceMoney | FinanceMoneyV0 | undefined): number | null {
  if (!m) return null;
  const v2 = m as FinanceMoney;
  const v0 = m as FinanceMoneyV0;
  const code = v2.currencyCode ?? v0.CurrencyCode;
  const amount = v2.currencyAmount ?? v0.CurrencyAmount;
  if (code !== "JPY" || typeof amount !== "number" || !Number.isFinite(amount)) return null;
  const rounded = Math.round(amount);
  if (Math.abs(amount - rounded) > 1e-6 || !Number.isSafeInteger(rounded)) return null;
  return rounded === 0 ? 0 : rounded; // -0 を 0 に
}

const squash = (s: string) => s.toLowerCase().replace(/[\s_\-/]/g, "");

/** 内訳の名前（と取引の種類）から区分を決める */
export function classifyLine(label: string, transactionType: string, description: string): FinanceCategory {
  const t = squash(`${transactionType} ${description}`);
  if (/transfer|disburse|payout/.test(t)) return "transfer";
  const s = squash(label);
  if (/advertis|productads|sponsored/.test(s) || /advertis|productads|sponsored/.test(t)) return "ads";
  if (s.includes("tax")) return "tax";
  if (/promotion|discount|coupon/.test(s)) return "promotion";
  if (/fba|fulfil|storage|inbound|removal|disposal|chargeback|warehouse|placement|labeling/.test(s)) return "fba_fees";
  if (/commission|referral|closingfee|fee|subscription/.test(s)) return "amazon_fees";
  if (/principal|principle|productcharge|shipping|giftwrap|sales|price/.test(s)) return t.includes("refund") ? "refund" : "sales";
  if (t.includes("refund")) return "refund";
  return "other";
}

/**
 * 入金に入る取引か。支払い保留の注文は「保留された元の取引」（DEFERRED、解除後は DEFERRED_RELEASED）と
 * 「保留が解けたときの取引」（RELEASED）の2つで出る。入金に入るのは後者だけなので、元の取引は数えない
 */
export function countsInPayout(t: { transactionStatus?: string }): boolean {
  const s = String(t.transactionStatus ?? "").trim().toUpperCase();
  return s !== "DEFERRED" && s !== "DEFERRED_RELEASED";
}

export type FinanceLine = { label: string; category: FinanceCategory; amount: number };

export type MappedTransaction = {
  key: string;
  type: string;
  description: string | null;
  status: string | null;
  postedAt: Date;
  orderNo: string | null;
  sellerSku: string | null;
  quantity: number | null;
  total: number;
  lines: FinanceLine[];
  /** 内訳で説明できなかった額（「（内訳なし）」の行の金額の絶対値の合計） */
  unexplained: number;
};

const clip = (s: string | undefined, n: number): string | null => {
  const t = String(s ?? "").trim();
  return t ? t.slice(0, n) : null;
};

/** 内訳の木を葉の行にする。金額が読めない枝があれば null */
function leaves(nodes: FinanceBreakdown[], prefix: string[]): { label: string; amount: number }[] | null {
  const out: { label: string; amount: number }[] = [];
  for (const n of nodes) {
    const name = String(n.breakdownType ?? "").trim() || "（名前なし）";
    const path = [...prefix, name];
    const amount = yenOf(n.breakdownAmount);
    const kids = n.breakdowns?.length ? leaves(n.breakdowns, path) : [];
    if (kids === null) return null;
    if (kids.length === 0) {
      if (amount === null) return null;
      if (amount !== 0) out.push({ label: path.join(" / "), amount });
      continue;
    }
    out.push(...kids);
    if (amount !== null) {
      const rest = amount - kids.reduce((a, k) => a + k.amount, 0);
      if (rest !== 0) out.push({ label: `${path.join(" / ")}（内訳の残り）`, amount: rest });
    }
  }
  return out;
}

export type MapResult = { ok: true; tx: MappedTransaction } | { ok: false; reason: string };

/** 取引1件を DB に入れる形にする。index は同じまとまりの中の順番（ID がないときの鍵に使う） */
export function mapTransaction(t: FinanceTransaction, index: number): MapResult {
  const total = yenOf(t.totalAmount);
  if (total === null) return { ok: false, reason: "金額が円で読めない" };
  const posted = t.postedDate ? new Date(t.postedDate) : null;
  if (!posted || Number.isNaN(posted.getTime())) return { ok: false, reason: "日時が読めない" };
  const type = clip(t.transactionType, 60) ?? "（種類なし）";
  const description = clip(t.description, 120);

  // 取引の内訳がなければ、品目ごとの内訳を使う
  const tree = t.breakdowns?.length ? t.breakdowns : (t.items ?? []).flatMap((i) => i.breakdowns ?? []);
  const raw = leaves(tree, []);
  if (raw === null) return { ok: false, reason: "内訳の金額が円で読めない" };
  const lines: FinanceLine[] = raw.map((r) => ({
    label: r.label.slice(0, 200),
    category: classifyLine(r.label, type, description ?? ""),
    amount: r.amount,
  }));
  const rest = total - lines.reduce((a, l) => a + l.amount, 0);
  if (rest !== 0) {
    const label = `（内訳なし）${[type, description].filter(Boolean).join(" / ")}`.slice(0, 200);
    lines.push({ label, category: classifyLine(label, type, description ?? ""), amount: rest });
  }

  const orderId = t.relatedIdentifiers?.find((r) => r.relatedIdentifierName === "ORDER_ID")?.relatedIdentifierValue?.trim();
  const contexts = [...(t.contexts ?? []), ...(t.items ?? []).flatMap((i) => i.contexts ?? [])];
  const product = contexts.filter((c) => c.sku || Number.isInteger(c.quantityShipped));
  const sku = clip(product.find((c) => c.sku)?.sku, 40);
  const qty = product.reduce((a, c) => a + (Number.isInteger(c.quantityShipped) && (c.quantityShipped as number) > 0 ? (c.quantityShipped as number) : 0), 0);
  const key =
    clip(t.transactionId, 200) ?? `${type}|${posted.toISOString()}|${total}|${orderId ?? ""}|#${index}`.slice(0, 200);

  return {
    ok: true,
    tx: {
      key,
      type,
      description,
      status: clip(t.transactionStatus, 30),
      postedAt: posted,
      orderNo: orderId && /^\d{3}-\d{7}-\d{7}$/.test(orderId) ? orderId : null,
      sellerSku: sku,
      quantity: product.length ? qty : null,
      total,
      lines,
      unexplained: Math.abs(rest),
    },
  };
}

export type MappedGroup = {
  groupId: string;
  status: "Open" | "Closed";
  fundTransferStatus: string | null;
  periodStart: Date;
  periodEnd: Date | null;
  depositDate: string | null;
  total: number;
  beginningBalance: number | null;
};

/** 入金のまとまり1件。円でない・形が読めないものは null（日本の口座への入金だけを扱う） */
export function mapGroup(g: FinancialEventGroup): MappedGroup | null {
  const groupId = String(g.FinancialEventGroupId ?? "").trim();
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(groupId)) return null;
  const start = g.FinancialEventGroupStart ? new Date(g.FinancialEventGroupStart) : null;
  if (!start || Number.isNaN(start.getTime())) return null;
  const end = g.FinancialEventGroupEnd ? new Date(g.FinancialEventGroupEnd) : null;
  const total = g.OriginalTotal ? yenOf(g.OriginalTotal) : 0;
  if (total === null) return null;
  const closed = g.ProcessingStatus === "Closed" && end !== null && !Number.isNaN(end.getTime());
  return {
    groupId,
    status: closed ? "Closed" : "Open",
    fundTransferStatus: clip(g.FundTransferStatus, 40),
    periodStart: start,
    periodEnd: end && !Number.isNaN(end.getTime()) ? end : null,
    depositDate: g.FundTransferDate ? jstDate(g.FundTransferDate) : null,
    total,
    beginningBalance: g.BeginningBalance ? yenOf(g.BeginningBalance) : null,
  };
}

export type SettlementTotals = Record<FinanceCategory, number>;

export function emptyTotals(): SettlementTotals {
  return Object.fromEntries(FINANCE_CATEGORIES.map((c) => [c, 0])) as SettlementTotals;
}

/** 区分ごとに足す */
export function totalsByCategory(lines: { category: FinanceCategory; amount: number }[]): SettlementTotals {
  const t = emptyTotals();
  for (const l of lines) t[l.category] += l.amount;
  return t;
}

/**
 * 検算：Amazon が示す入金額 −（前回からの繰越 ＋ 取り込んだ取引（振込・振替を除く）の合計）。
 * Amazon の入金額には繰越が入っている（前回がマイナスなら、その分が差し引かれる）。
 * 締め前は比べない（null）。0 なら合っている
 */
export function settlementDiff(
  s: { status: "Open" | "Closed"; total: number; beginningBalance?: number | null },
  totals: SettlementTotals,
): number | null {
  if (s.status !== "Closed") return null;
  const sum = FINANCE_CATEGORIES.filter((c) => c !== "transfer").reduce((a, c) => a + totals[c], 0);
  return s.total - (s.beginningBalance ?? 0) - sum;
}
