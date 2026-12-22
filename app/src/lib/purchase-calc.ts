// 仕入れの金額の計算と、入力の確かめ。DBを使わないので、そのままテストできる（CLAUDE.md ルール5・10）。
// 金額はすべて円の整数。部品の消費税は10%。

export const PAYMENT_METHODS = ["card", "bank", "cash", "cod", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/** 注文と同時に払い終わる支払い方（カード・現金・その他のコード決済など）。振込・代引きはあとで払う（仕様書 F3） */
export function paidAtOrder(method: string): boolean {
  return method === "card" || method === "cash" || method === "other";
}

/** 仕入れの2つの軸（仕様書 F3）。モノの状態の並び順と、まだ在庫反映が終わっていない状態 */
export const GOODS_STATUSES = ["ordered", "in_transit", "arrived", "partially_received", "received", "cancelled"] as const;
export const OPEN_GOODS_STATUSES: readonly string[] = ["ordered", "in_transit", "arrived", "partially_received"];

/** 注文からこの日数を過ぎても在庫反映済みにならない仕入れは ToDo で知らせる（仕様書 F3。最初は10日） */
export const PURCHASE_OVERDUE_DAYS = 10;

export const CLOSE_REASONS = ["shortage", "cancelled"] as const;
export type CloseReason = (typeof CLOSE_REASONS)[number];

/** 届かない数（閉じる数）：0 から「まだ入荷していない数」まで。0 は閉じたのを戻す */
export function parseCloseQty(raw: string, qty: number, received: number): { ok: true; value: number } | { ok: false; message: string } {
  const v = raw.normalize("NFKC").trim();
  if (!/^\d{1,6}$/.test(v)) return { ok: false, message: "届かない数を0以上の整数で入れてください。" };
  const n = Number(v);
  if (received + n > qty) return { ok: false, message: `届かない数は ${qty - received}個 までです（仕入れ ${qty}個、入荷済み ${received}個）。` };
  return { ok: true, value: n };
}

/** 支払い済みにする日：空なら今日。未来・おかしな日付・注文日より前は断る */
export function parsePaidOn(raw: string, orderedOn: string, today: string): { ok: true; value: string } | { ok: false; message: string } {
  const v = raw.normalize("NFKC").trim() || today;
  if (!isDate(v)) return { ok: false, message: "支払った日を正しく入れてください。" };
  if (v > today) return { ok: false, message: "支払った日が未来になっています。" };
  if (v < orderedOn) return { ok: false, message: "支払った日が注文日より前になっています。" };
  return { ok: true, value: v };
}

export const MAX_LINES = 50;
export const MAX_QTY = 999;
export const MAX_UNIT_PRICE = 10_000_000;

/**
 * 税込価格を税抜と消費税（10%）に分ける。税抜は 価格÷1.1 を四捨五入
 * （÷11 なので、ちょうど .5 になることはない）
 */
export function splitTax10(priceInclTax: number): { excl: number; tax: number } {
  const excl = Math.round((priceInclTax * 10) / 11);
  return { excl, tax: priceInclTax - excl };
}

export type LineInput = {
  /** 部品の型番（送料・手数料などは null） */
  partModelId: number | null;
  description: string;
  qty: number;
  /** 税込の単価 */
  unitPrice: number;
};

/** 明細から合計（税込）と、領収書に消費税の記載がないときに使う消費税を出す */
export function purchaseTotals(lines: Pick<LineInput, "qty" | "unitPrice">[]): { total: number; tax: number } {
  const total = lines.reduce((sum, l) => sum + l.qty * l.unitPrice, 0);
  return { total, tax: splitTax10(total).tax };
}

/** 下書きを確定するときの合計・消費税と、メールの合計とのちがい（自動でも、人が手で確定するときも同じ。仕様書 F3） */
export type DraftTotals = {
  /** 明細の合計。メールの合計とちがっても、これで登録する */
  total: number;
  tax: number;
  /** メールの合計とちがうときの、メールの合計。合うとき・メールの合計が読めなかったときは null */
  mismatchedMailTotal: number | null;
  /** ちがうときに下書きに残す文 */
  note: string | null;
};

/** メールの消費税を使うのは、合計が合うときだけ。合わない・合計が読めなかったときは、明細の合計から計算する */
export function draftTotals(lines: Pick<LineInput, "qty" | "unitPrice">[], mail: { total: number | null; tax: number | null }): DraftTotals {
  const { total, tax } = purchaseTotals(lines);
  if (mail.total === total) return { total, tax: mail.tax !== null && mail.tax <= total ? mail.tax : tax, mismatchedMailTotal: null, note: null };
  if (mail.total === null) return { total, tax, mismatchedMailTotal: null, note: null };
  const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;
  return { total, tax, mismatchedMailTotal: mail.total, note: `明細の合計（${yen(total)}）がメールの合計（${yen(mail.total)}）と合いません。明細の合計で登録しました。` };
}

/**
 * 金額 total を重み weights の比で振り分ける（仕様書 F7）。円未満は切り捨て、余った円は端数の大きい行から1円ずつ
 * （端数が同じなら前の行から）。合計は total とぴったり合う。重みがすべて 0 なら均等に。
 * 掛け算が大きくなっても狂わないよう BigInt で計算する。
 */
export function allocate(total: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("振り分ける額は0以上の整数");
  if (weights.some((w) => !Number.isSafeInteger(w) || w < 0)) throw new Error("重みは0以上の整数");
  if (weights.length === 0) return [];
  const w = weights.every((x) => x === 0) ? weights.map(() => BigInt(1)) : weights.map(BigInt);
  const sum = w.reduce((a, b) => a + b, BigInt(0));
  const t = BigInt(total);
  const base = w.map((x) => (t * x) / sum);
  const rem = w.map((x) => (t * x) % sum);
  let left = Number(t - base.reduce((a, b) => a + b, BigInt(0)));
  const order = rem.map((r, i) => [r, i] as const).sort((a, b) => (a[0] === b[0] ? a[1] - b[1] : a[0] > b[0] ? -1 : 1));
  const out = base.map(Number);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i] += 1;
    left -= 1;
  }
  return out;
}

/** 明細1行の税抜の額（単価から計算した消費税を引いて数を掛ける） */
export function lineExclTax(l: Pick<LineInput, "qty" | "unitPrice">): number {
  return l.qty * splitTax10(l.unitPrice).excl;
}

/**
 * 送料・代引き手数料など（部品以外の行）の税抜の合計を、部品の行に税抜の金額で振り分ける（金額がすべて 0 なら数で）。
 * 値引き・ポイントの行（単価がマイナス）も同じ決まりで振り分け、合計がマイナスなら部品の原価から引く（0091）。
 * 部品の税抜の合計より大きい値引きは振り分けられない（原価がマイナスになるため。エラーにする）。
 * 返すのは行ごとの振り分け額（部品以外の行は 0）。DB は合計が合わない仕入れを登録させない（0028）
 */
export function allocateExtras(lines: Pick<LineInput, "partModelId" | "qty" | "unitPrice">[]): number[] {
  const extra = lines.filter((l) => l.partModelId === null).reduce((sum, l) => sum + lineExclTax(l), 0);
  const parts = lines.flatMap((l, i) => (l.partModelId === null ? [] : [i]));
  const out = lines.map(() => 0);
  if (parts.length === 0) return out;
  const byAmount = parts.map((i) => lineExclTax(lines[i]));
  if (extra < 0) {
    if (-extra > byAmount.reduce((a, b) => a + b, 0)) throw new Error("値引きが部品の額を超えています");
    // 0 円の部品からは引けないので、金額だけで分ける
    allocate(-extra, byAmount).forEach((v, k) => (out[parts[k]] = v === 0 ? 0 : -v));
    return out;
  }
  // 部品がすべて 0 円（無料の付属品など）なら数で分ける
  const shares = allocate(extra, byAmount.some((w) => w > 0) ? byAmount : parts.map((i) => lines[i].qty));
  parts.forEach((i, k) => (out[i] = shares[k]));
  return out;
}

/** 行に振り分けた額を部品1個ずつに分けたときの額（安い方・高い方と、高い方の個数）。入荷のときに DB が同じ決まりで分ける */
export function perUnitAlloc(alloc: number, qty: number): { low: number; high: number; highCount: number } {
  const low = Math.floor(alloc / qty);
  const highCount = alloc - low * qty;
  return { low, high: highCount > 0 ? low + 1 : low, highCount };
}

export type PurchaseInput = {
  supplierId: number;
  /** 仕入先の注文番号（ないときは null） */
  orderNo: string | null;
  /** 'YYYY-MM-DD' */
  orderedOn: string;
  paymentMethod: PaymentMethod;
  lines: LineInput[];
  total: number;
  /** 領収書のうち消費税 */
  tax: number;
};

export type Parsed = { ok: true; value: PurchaseInput } | { ok: false; errors: string[] };

function int(v: unknown): number | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.normalize("NFKC").replace(/[,\s円¥]/g, "") : "";
  return /^\d+$/.test(s) ? Number(s) : null;
}

export function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/**
 * 画面から届いた値を確かめて、登録できる形にする。
 * 合計は明細から計算し直す（画面の表示は信じない）。消費税は空なら計算した値を使う。
 */
export function parsePurchaseInput(
  raw: {
    supplierId: unknown;
    orderNo: unknown;
    orderedOn: unknown;
    paymentMethod: unknown;
    tax: unknown;
    lines: unknown;
  },
  today: string,
): Parsed {
  const errors: string[] = [];

  const supplierId = int(raw.supplierId);
  if (!supplierId) errors.push("仕入先を選んでください。");

  const orderNoText = typeof raw.orderNo === "string" ? raw.orderNo.normalize("NFKC").trim() : "";
  if (orderNoText.length > 60) errors.push("注文番号が長すぎます（60文字まで）。");

  const orderedOn = typeof raw.orderedOn === "string" ? raw.orderedOn : "";
  if (!isDate(orderedOn)) errors.push("注文日を正しく入れてください。");
  else if (orderedOn > today) errors.push("注文日が未来になっています。");

  const paymentMethod = PAYMENT_METHODS.find((m) => m === raw.paymentMethod);
  if (!paymentMethod) errors.push("支払い方法を選んでください。");

  const lines: LineInput[] = [];
  const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
  if (rawLines.length === 0) errors.push("明細を1行以上入れてください。");
  if (rawLines.length > MAX_LINES) errors.push(`明細は${MAX_LINES}行までです。`);
  rawLines.slice(0, MAX_LINES).forEach((l: unknown, i) => {
    const row = (l ?? {}) as Record<string, unknown>;
    const n = i + 1;
    const isOther = row.partModelId === null || row.partModelId === ""; // 部品以外（送料など）
    const partModelId = isOther ? null : int(row.partModelId);
    if (!isOther && !partModelId) errors.push(`${n}行目：部品を選んでください。`);
    const description = typeof row.description === "string" ? row.description.trim() : "";
    if (isOther && (description.length < 1 || description.length > 100)) {
      errors.push(`${n}行目：部品以外（送料など）は内容を書いてください。`);
    }
    const qty = int(row.qty);
    if (!qty || qty > MAX_QTY) errors.push(`${n}行目：数量は1〜${MAX_QTY}にしてください。`);
    const unitPrice = int(row.unitPrice);
    if (unitPrice === null || unitPrice > MAX_UNIT_PRICE) errors.push(`${n}行目：単価（税込）を円で入れてください。`);
    lines.push({ partModelId, description, qty: qty ?? 0, unitPrice: unitPrice ?? 0 });
  });
  if (rawLines.length > 0 && !lines.some((l) => l.partModelId !== null)) {
    errors.push("部品の明細が1行もありません（送料だけの仕入れは登録できません）。");
  }

  const { total, tax: defaultTax } = purchaseTotals(lines);
  const taxText = typeof raw.tax === "string" ? raw.tax.trim() : raw.tax;
  const tax = taxText === "" || taxText == null ? defaultTax : int(taxText);
  if (tax === null) errors.push("うち消費税は円の数字で入れてください（空なら自動で計算します）。");
  else if (tax > total) errors.push("うち消費税が合計より大きくなっています。");

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      supplierId: supplierId!,
      orderNo: orderNoText || null,
      orderedOn,
      paymentMethod: paymentMethod!,
      lines,
      total,
      tax: tax!,
    },
  };
}

/** 元箱の棚番をそろえる（例: ｂ－７ → B-7） */
export function normalizeBoxLocation(raw: string): string {
  return raw
    .normalize("NFKC")
    .trim()
    .toUpperCase()
    .replace(/[‐‑‒–—―ー−－]/g, "-")
    .replace(/\s+/g, "");
}

// ---------------------------------------------------------------------
// 発送（追跡番号）
// ---------------------------------------------------------------------

export const CARRIERS = ["yamato", "sagawa", "japanpost", "seino", "amazon", "other"] as const;
export type Carrier = (typeof CARRIERS)[number];

/**
 * 追跡番号をそろえる。ハイフン・空白を取り、全角を半角・英字を大文字にする。
 * 送り状のバーコード（Codabar）を読むと前後に A〜D が付くことがあるので、数字を挟んでいれば外す。
 * 例: 「1234-5678-9012」「ａ123456789012ａ」→ 123456789012
 */
export function normalizeTracking(raw: string): string {
  const s = raw.normalize("NFKC").toUpperCase().replace(/[^0-9A-Z]/g, "");
  const codabar = s.match(/^[A-D](\d{6,30})[A-D]$/);
  return codabar ? codabar[1] : s;
}

export function isTrackingNo(s: string): boolean {
  return /^[0-9A-Z]{6,30}$/.test(s);
}
