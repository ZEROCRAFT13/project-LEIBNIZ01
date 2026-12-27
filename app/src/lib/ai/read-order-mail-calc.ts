// 読めなかったショップのメールの読み取り（ローカルLLM）の決め方（DB を使わない）。
//   ・ショップ（読み方・仕入先）はプログラムが決める。モデルには決めさせない
//   ・モデルには「書いてある値を読む」だけをさせ、計算はさせない。検算はプログラムでする（ルール5）
//   ・返ってきた値は形と範囲を確かめ、合わない行・値は捨てる。宛名・住所・電話番号らしいものは入れない
//   ・注文番号・追跡番号は、メールの本文に本当に書いてあるものだけを使う（モデルが作った番号で、別の仕入れを動かさない）

import {
  checkParsedOrder,
  normalizeMailText,
  PART_CATEGORIES,
  type LineHint,
  type PartCat,
  type ParsedLine,
  type ParsedOrder,
} from "@/lib/order-mail";
import {
  CARRIERS,
  isTrackingNo,
  normalizeTracking,
  PAYMENT_METHODS,
  type Carrier,
  type PaymentMethod,
} from "@/lib/purchase-calc";
import type { MailEvent } from "@/lib/shipping-mail";

/** メールのショップ（core.gmail_messages.shop）ごとの読み方の名前と仕入先の名前（読み方の名前は、決まった形で読むときと同じにする） */
export const MAIL_SHOPS: Record<
  string,
  { parser: string; supplierName: string }
> = {
  ドスパラ: { parser: "dospara", supplierName: "ドスパラ" },
  "Joshin web": { parser: "joshin", supplierName: "Joshin" },
  "Amazon.co.jp": { parser: "amazon", supplierName: "Amazon" },
  ソフマップ: { parser: "sofmap", supplierName: "ソフマップ" },
  コジマネット: { parser: "kojima", supplierName: "コジマ" }, // 発送のメールの読み方と同じ仕入先の名前
  アプライドネット: { parser: "applied", supplierName: "アプライドネット" },
};

/** 決まった形の発送のメールの読み方の名前 → メールのショップ */
export const SHOP_OF_PARSER: Record<string, string> = Object.fromEntries(
  Object.entries(MAIL_SHOPS).map(([shop, v]) => [v.parser, shop]),
);

/** 決まったショップのほか：送り主から作るショップの名前（「?」で始める）。AI が読み、仕入先は自動で作る */
export const UNKNOWN_SHOP_PREFIX = "?";
export function shopInfoOf(
  shop: string,
  shopName: string | null,
): { parser: string; supplierName: string } {
  const known = MAIL_SHOPS[shop];
  if (known) return known;
  const fallback = shop.startsWith(UNKNOWN_SHOP_PREFIX) ? shop.slice(1) : shop;
  return { parser: "ai", supplierName: (shopName || fallback).slice(0, 100) };
}

export const MAX_MAIL_CHARS = 5000;
const MAX_LINES = 40;
const MAX_YEN = 100_000_000;

/** 明細1行の形 */
const LINE_ITEM = {
  type: "object",
  properties: {
    description: { type: "string" },
    qty: { type: "integer" },
    unit_price: { type: ["integer", "null"] },
    line_total: { type: "integer" },
    kind: { type: "string", enum: ["item", "fee"] },
    is_pc_part: { type: "boolean" },
    category: { type: "string", enum: [...PART_CATEGORIES] },
    maker: { type: ["string", "null"] },
    model_no: { type: ["string", "null"] },
  },
  required: [
    "description",
    "qty",
    "unit_price",
    "line_total",
    "kind",
    "is_pc_part",
    "category",
    "maker",
    "model_no",
  ],
} as const;

/** Ollama に渡す答えの形 */
export const READ_ORDER_MAIL_FORMAT = {
  type: "object",
  properties: {
    mail_type: {
      type: "string",
      enum: ["order", "shipping", "delivered", "other"],
    },
    shop_name: { type: ["string", "null"] },
    order_no: { type: ["string", "null"] },
    ordered_on: { type: ["string", "null"] },
    payment: { type: ["string", "null"], enum: [...PAYMENT_METHODS, null] },
    total: { type: ["integer", "null"] },
    tax: { type: ["integer", "null"] },
    lines: { type: "array", items: LINE_ITEM },
    other_orders: {
      type: "array",
      items: {
        type: "object",
        properties: {
          order_no: { type: ["string", "null"] },
          ordered_on: { type: ["string", "null"] },
          payment: {
            type: ["string", "null"],
            enum: [...PAYMENT_METHODS, null],
          },
          total: { type: ["integer", "null"] },
          tax: { type: ["integer", "null"] },
          lines: { type: "array", items: LINE_ITEM },
        },
        required: [
          "order_no",
          "ordered_on",
          "payment",
          "total",
          "tax",
          "lines",
        ],
      },
    },
    shipments: {
      type: "array",
      items: {
        type: "object",
        properties: {
          order_no: { type: "string" },
          carrier: { type: "string", enum: [...CARRIERS] },
          tracking_no: { type: "string" },
        },
        required: ["order_no", "carrier", "tracking_no"],
      },
    },
  },
  required: [
    "mail_type",
    "shop_name",
    "order_no",
    "ordered_on",
    "payment",
    "total",
    "tax",
    "lines",
    "other_orders",
    "shipments",
  ],
} as const;

export const AI_DRAFT_NOTE = "AI が読んだ注文です。";

/** 型番の比べ方（全角→半角・大文字・空白と記号を取る） */
export const modelKey = (s: string) =>
  s
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s\-‐－ー―_./()]/g, "");

/** 明細の見立て（PC の部品か・種類・メーカー・型番）。型番は商品名に書いてあるものだけ。おかしければ null */
export function parseLineHint(
  l: Record<string, unknown>,
  description: string,
): LineHint | null {
  if (typeof l.is_pc_part !== "boolean") return null;
  const category = (PART_CATEGORIES as readonly string[]).includes(
    l.category as string,
  )
    ? (l.category as PartCat)
    : "other";
  const str = (v: unknown) =>
    typeof v === "string"
      ? v.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 60)
      : "";
  const maker = str(l.maker);
  let modelNo = str(l.model_no);
  if (
    modelNo &&
    (modelKey(modelNo).length < 3 ||
      !modelKey(description).includes(modelKey(modelNo)))
  )
    modelNo = "";
  return {
    isPart: l.is_pc_part,
    category,
    maker: maker && !looksLikePersonalInfo(maker) ? maker : null,
    modelNo: modelNo || null,
  };
}

export type OrderMailReading =
  /** order：1つ目の注文。orders：メールに入っていた注文すべて（1つ目を含む） */
  | {
      mailType: "order";
      order: ParsedOrder;
      orders: ParsedOrder[];
      dropped: number;
    }
  /** 発送・配達済み：本文に書いてある番号だけの知らせ。dropped は本文にない・形がおかしいので捨てた数 */
  | { mailType: "shipping" | "delivered"; events: MailEvent[]; dropped: number }
  | { mailType: "other" };

/** 番号を比べる形（全角→半角・大文字・空白とハイフンを取る） */
const compact = (s: string) =>
  s
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s\-‐－ー―]/g, "");

/** その番号が本文に書いてあるか（短すぎる番号は、たまたま合うので認めない） */
export function appearsInMail(mailText: string, no: string): boolean {
  const n = compact(no);
  return n.length >= 5 && compact(mailText).includes(n);
}

/**
 * 本文に「注文番号」として書いてある番号が1つだけなら、その番号。
 * Claude に送るときは長い番号も伏せ字になり、AI の答えに注文番号が入らないため（番号がないと、同じ注文を二重に登録しうる）
 */
export function onlyOrderNoInMail(mailText: string): string | null {
  const found = new Set(
    [...mailText.matchAll(/注文番号[ \t\])】>」]*[:：]?\s*([0-9A-Z][0-9A-Z-]{5,39})(?![0-9A-Za-z-])/g)].map((m) => m[1]),
  );
  return found.size === 1 ? [...found][0] : null;
}

function orderNoOf(v: unknown): string | null {
  const s =
    typeof v === "string" ? v.normalize("NFKC").trim().toUpperCase() : "";
  return /^[0-9A-Z-]{3,40}$/.test(s) ? s : null;
}

const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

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
  const m = v
    .normalize("NFKC")
    .trim()
    .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (!m) return null;
  const s = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s)
    return null;
  if (s < "2015-01-01" || s > today) return null;
  return s;
}

/**
 * モデルの答えを確かめて、下書きにする形にする。形がまったくちがえば null（もう一度読ませる）。
 * shop：プログラムが決めたショップ。receivedOn：メールを受け取った日（注文日がなければ使う）
 */
export function parseOrderMailReading(
  output: unknown,
  shop: string,
  receivedOn: string | null,
  today: string,
  mailText: string,
): OrderMailReading | null {
  if (!output || typeof output !== "object") return null;
  const o = output as Record<string, unknown>;
  // ショップの名前：決まったショップはプログラムが決める。ほかは AI が読んだ名前（メールに書いてあるものだけ）か送り主
  const readName =
    typeof o.shop_name === "string"
      ? normalizeMailText(o.shop_name).replace(/\s+/g, " ").trim().slice(0, 100)
      : "";
  const shopName =
    readName &&
    !looksLikePersonalInfo(readName) &&
    mailText.replace(/\s+/g, " ").includes(readName)
      ? readName
      : null;
  const shopInfo = shopInfoOf(shop, shopName);
  if (o.mail_type === "other") return { mailType: "other" };
  if (o.mail_type === "shipping") return shippingReading(o, mailText);
  if (o.mail_type === "delivered") {
    const orderNo = orderNoOf(o.order_no);
    if (orderNo && appearsInMail(mailText, orderNo)) {
      return {
        mailType: "delivered",
        events: [
          { orderNo, event: "delivered", carrier: null, trackingNo: null },
        ],
        dropped: 0,
      };
    }
    return { mailType: "delivered", events: [], dropped: o.order_no ? 1 : 0 };
  }
  if (o.mail_type !== "order" || !Array.isArray(o.lines)) return null;
  const first = parseOneOrder(o, shopInfo, receivedOn, today, mailText);
  const others = Array.isArray(o.other_orders) && o.other_orders.length > 0;
  // 番号が空か、伏せ字（［番号］など）のままのときだけ。ちがう番号を答えたときは、これまでどおり空にする
  const hidden = o.order_no == null || /[［\[].*番号[］\]]/.test(String(o.order_no));
  if (!first.order.orderNo && hidden && !others) {
    const no = onlyOrderNoInMail(mailText);
    if (no) {
      first.order = {
        ...first.order,
        orderNo: no,
        issues: first.order.issues.filter((i) => !i.includes("注文番号")),
      };
    }
  }
  const orders = [first.order];
  let dropped = first.dropped;
  // 1通に注文が2つ以上（Amazon など）：2つ目からは other_orders に入っている
  for (const raw of Array.isArray(o.other_orders)
    ? o.other_orders.slice(0, 9)
    : []) {
    const x = (raw ?? {}) as Record<string, unknown>;
    if (!Array.isArray(x.lines)) continue;
    const r = parseOneOrder(x, shopInfo, receivedOn, today, mailText);
    if (r.order.orderNo && orders.some((y) => y.orderNo === r.order.orderNo))
      continue;
    orders.push(r.order);
    dropped += r.dropped;
  }
  return { mailType: "order", order: first.order, orders, dropped };
}

/** 注文1つ分を確かめる（明細・注文番号・注文日・支払い・合計） */
function parseOneOrder(
  o: Record<string, unknown>,
  shopInfo: { parser: string; supplierName: string },
  receivedOn: string | null,
  today: string,
  mailText: string,
): { order: ParsedOrder; dropped: number } {
  const linesIn = o.lines as unknown[];

  const issues: string[] = [AI_DRAFT_NOTE];
  const lines: ParsedLine[] = [];
  let dropped = 0;
  for (const raw of linesIn.slice(0, MAX_LINES)) {
    const l = (raw ?? {}) as Record<string, unknown>;
    const description =
      typeof l.description === "string"
        ? normalizeMailText(l.description).replace(/\s+/g, " ").trim()
        : "";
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
    const hint = parseLineHint(l, description);
    lines.push({
      description,
      qty: l.qty as number,
      unitPrice: (l.unit_price as number | null) ?? null,
      lineTotal: l.line_total as number,
      kind: l.kind as "item" | "fee",
      ...(hint ? { hint } : {}),
    });
  }
  if (linesIn.length > MAX_LINES) dropped += linesIn.length - MAX_LINES;
  if (dropped > 0)
    issues.push(
      `読み取った明細のうち ${dropped}行は、形がおかしいので入れていません。メールと見比べてください。`,
    );

  let orderNo = orderNoOf(o.order_no);
  if (orderNo && !appearsInMail(mailText, orderNo)) {
    issues.push(
      `読み取った注文番号（${orderNo}）がメールに見つからないので、入れていません。`,
    );
    orderNo = null;
  }
  let orderedOn = ymd(o.ordered_on, today);
  if (!orderedOn && receivedOn && /^\d{4}-\d{2}-\d{2}$/.test(receivedOn)) {
    orderedOn = receivedOn;
    issues.push(
      `注文日はメールを受け取った日（${receivedOn}）にしました。ちがっていたら直してください。`,
    );
  }
  const payment = (PAYMENT_METHODS as readonly string[]).includes(
    o.payment as string,
  )
    ? (o.payment as PaymentMethod)
    : null;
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
  return { order, dropped };
}

/** 発送のメール：注文番号と追跡番号が本文に書いてあるものだけを知らせにする */
function shippingReading(
  o: Record<string, unknown>,
  mailText: string,
): OrderMailReading {
  const events: MailEvent[] = [];
  const list = Array.isArray(o.shipments) ? o.shipments.slice(0, 20) : [];
  let dropped = 0;
  for (const raw of list) {
    const x = (raw ?? {}) as Record<string, unknown>;
    const orderNo = orderNoOf(x.order_no);
    const trackingNo =
      typeof x.tracking_no === "string" ? normalizeTracking(x.tracking_no) : "";
    const carrier = (CARRIERS as readonly string[]).includes(
      x.carrier as string,
    )
      ? (x.carrier as Carrier)
      : null;
    if (
      !orderNo ||
      !carrier ||
      !isTrackingNo(trackingNo) ||
      !appearsInMail(mailText, orderNo) ||
      !appearsInMail(mailText, trackingNo)
    ) {
      dropped += 1;
      continue;
    }
    if (
      !events.some((e) => e.orderNo === orderNo && e.trackingNo === trackingNo)
    ) {
      events.push({ orderNo, event: "shipped", carrier, trackingNo });
    }
  }
  return { mailType: "shipping", events, dropped };
}
