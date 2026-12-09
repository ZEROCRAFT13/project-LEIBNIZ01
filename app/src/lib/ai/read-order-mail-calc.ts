// 読めなかったショップのメールの読み取り（ローカルLLM）の決め方（DB を使わない）。
//   ・ショップ（読み方・仕入先）はプログラムが決める。モデルには決めさせない
//   ・モデルには「書いてある値を読む」だけをさせ、計算はさせない。検算はプログラムでする（ルール5）
//   ・返ってきた値は形と範囲を確かめ、合わない行・値は捨てる。宛名・住所・電話番号らしいものは入れない

import { checkParsedOrder, normalizeMailText, type ParsedLine, type ParsedOrder } from "@/lib/order-mail";
import { PAYMENT_METHODS, type PaymentMethod } from "@/lib/purchase-calc";

/** メールのショップ（core.gmail_messages.shop）ごとの読み方の名前と仕入先の名前（読み方の名前は、決まった形で読むときと同じにする） */
export const MAIL_SHOPS: Record<string, { parser: string; supplierName: string }> = {
  ドスパラ: { parser: "dospara", supplierName: "ドスパラ" },
  "Joshin web": { parser: "joshin", supplierName: "Joshin" },
  "Amazon.co.jp": { parser: "amazon", supplierName: "Amazon" },
  ソフマップ: { parser: "sofmap", supplierName: "ソフマップ" },
  コジマネット: { parser: "kojima", supplierName: "コジマ" }, // 発送のメールの読み方と同じ仕入先の名前
  アプライドネット: { parser: "applied", supplierName: "アプライドネット" },
};

export const MAX_MAIL_CHARS = 5000;
const MAX_LINES = 40;
const MAX_YEN = 100_000_000;

/** Ollama に渡す答えの形 */
export const READ_ORDER_MAIL_FORMAT = {
  type: "object",
  properties: {
    mail_type: { type: "string", enum: ["order", "shipping", "other"] },
    order_no: { type: ["string", "null"] },
    ordered_on: { type: ["string", "null"] },
    payment: { type: ["string", "null"], enum: [...PAYMENT_METHODS, null] },
    total: { type: ["integer", "null"] },
    tax: { type: ["integer", "null"] },
    lines: {
      type: "array",
      items: {
        type: "object",
        properties: {
          description: { type: "string" },
          qty: { type: "integer" },
          unit_price: { type: ["integer", "null"] },
          line_total: { type: "integer" },
          kind: { type: "string", enum: ["item", "fee"] },
        },
        required: ["description", "qty", "unit_price", "line_total", "kind"],
      },
    },
  },
  required: ["mail_type", "order_no", "ordered_on", "payment", "total", "tax", "lines"],
} as const;

export const AI_DRAFT_NOTE = "ローカルLLMが読んだ下書きです。商品・数量・金額をメールと見比べてから確定してください。";

export type OrderMailReading =
  | { mailType: "order"; order: ParsedOrder; dropped: number }
  | { mailType: "shipping" | "other" };

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

/** 宛名・住所・電話番号・メールアドレスらしいもの（商品名に紛れ込ませない） */
export function looksLikePersonalInfo(s: string): boolean {
  return (
    /〒|\b\d{3}-\d{4}\b/.test(s) ||
    /\b0\d{1,4}-\d{1,4}-\d{3,4}\b/.test(s) ||
    /[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(s) ||
    /(都|道|府|県).{1,6}(市|区|町|村)/.test(s) ||
    /(^|[^仕同模])様/.test(s) // 「仕様」「同様」「模様」は商品名にありうる
  );
}

function ymd(v: unknown, today: string): string | null {
  if (typeof v !== "string") return null;
  const m = v.normalize("NFKC").trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!m) return null;
  const s = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  if (s < "2015-01-01" || s > today) return null;
  return s;
}

/**
 * モデルの答えを確かめて、下書きにする形にする。形がまったくちがえば null（もう一度読ませる）。
 * shop：プログラムが決めたショップ。receivedOn：メールを受け取った日（注文日がなければ使う）
 */
export function parseOrderMailReading(output: unknown, shop: string, receivedOn: string | null, today: string): OrderMailReading | null {
  const shopInfo = MAIL_SHOPS[shop];
  if (!shopInfo || !output || typeof output !== "object") return null;
  const o = output as Record<string, unknown>;
  if (o.mail_type === "shipping" || o.mail_type === "other") return { mailType: o.mail_type };
  if (o.mail_type !== "order" || !Array.isArray(o.lines)) return null;

  const issues: string[] = [AI_DRAFT_NOTE];
  const lines: ParsedLine[] = [];
  let dropped = 0;
  for (const raw of o.lines.slice(0, MAX_LINES)) {
    const l = (raw ?? {}) as Record<string, unknown>;
    const description = typeof l.description === "string" ? normalizeMailText(l.description).replace(/\s+/g, " ").trim() : "";
    const ok =
      description.length >= 1 &&
      description.length <= 200 &&
      !looksLikePersonalInfo(description) &&
      isInt(l.qty, 1, 999) &&
      isInt(l.line_total, 0, MAX_YEN) &&
      (l.unit_price === null || isInt(l.unit_price, 0, MAX_YEN)) &&
      (l.kind === "item" || l.kind === "fee");
    if (!ok) {
      dropped += 1;
      continue;
    }
    lines.push({
      description,
      qty: l.qty as number,
      unitPrice: (l.unit_price as number | null) ?? null,
      lineTotal: l.line_total as number,
      kind: l.kind as "item" | "fee",
    });
  }
  if (o.lines.length > MAX_LINES) dropped += o.lines.length - MAX_LINES;
  if (dropped > 0) issues.push(`読み取った明細のうち ${dropped}行は、形がおかしいので入れていません。メールと見比べてください。`);

  const orderNoRaw = typeof o.order_no === "string" ? o.order_no.normalize("NFKC").trim().toUpperCase() : "";
  const orderNo = /^[0-9A-Z-]{3,40}$/.test(orderNoRaw) ? orderNoRaw : null;
  let orderedOn = ymd(o.ordered_on, today);
  if (!orderedOn && receivedOn && /^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) {
    orderedOn = receivedOn;
    issues.push(`注文日はメールを受け取った日（${receivedOn}）にしました。ちがっていたら直してください。`);
  }
  const payment = (PAYMENT_METHODS as readonly string[]).includes(o.payment as string) ? (o.payment as PaymentMethod) : null;
  const total = isInt(o.total, 1, MAX_YEN) ? o.total : null;
  const tax = isInt(o.tax, 0, MAX_YEN) ? o.tax : null;

  const order = checkParsedOrder({
    parser: shopInfo.parser,
    supplierName: shopInfo.supplierName,
    orderNo,
    orderedOn,
    paymentMethod: payment,
    total,
    tax,
    lines,
    issues,
  });
  return { mailType: "order", order, dropped };
}
