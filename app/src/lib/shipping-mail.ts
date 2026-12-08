// ショップの「発送のお知らせ」「配達済み」のメールを読んで、どの注文の荷物が、どの運送会社の何番で出たか（届いたか）を取り出す。
// DBを使わないので、そのままテストできる。ショップごとにメールの形が決まっているので、形に合わせて読む（AIは使わない）。
// 取り出すのは注文番号・運送会社・追跡番号だけ。宛名・住所・電話番号は読まない（返さない）。

import { normalizeMailText } from "@/lib/order-mail";
import { isTrackingNo, normalizeTracking, type Carrier } from "@/lib/purchase-calc";

export type MailEvent =
  | { orderNo: string; event: "shipped"; carrier: Carrier; trackingNo: string }
  | { orderNo: string; event: "delivered"; carrier: null; trackingNo: null };

export type ParsedShippingMail = {
  parser: string;
  /** core.suppliers の名前（同じ注文番号の仕入れが2つ以上あるときに見分ける） */
  supplierName: string;
  events: MailEvent[];
  /** 発送のメールだとわかったが、読めなかったところ */
  issues: string[];
};

/** 運送会社の名前を、仕入れの発送で使う記号にする */
export function carrierFrom(name: string): Carrier {
  const s = name.normalize("NFKC");
  if (/ヤマト|クロネコ|yamato/i.test(s)) return "yamato";
  if (/佐川|sagawa/i.test(s)) return "sagawa";
  if (/日本郵便|郵便|ゆうパック|ゆうパケット|ゆうメール|japan\s*post/i.test(s)) return "japanpost";
  if (/西濃|セイノー|seino/i.test(s)) return "seino";
  return "other";
}

/** 注文番号ごとに本文を区切る（1通に注文が2つ以上書いてあることがある） */
function byOrder(text: string, orderRe: RegExp): { orderNo: string; body: string }[] {
  const hits = [...text.matchAll(orderRe)];
  return hits.map((m, i) => ({
    orderNo: m[1].toUpperCase(),
    body: text.slice(m.index, i + 1 < hits.length ? hits[i + 1].index : undefined),
  }));
}

/**
 * 追跡番号を集める。trackingRe の1つめのグループは運送会社（なければ空）、2つめは追跡番号。
 * 運送会社は、追跡番号と同じところに書いてあればそれ、なければその前に書いてある一番近い運送会社を使う。
 */
function trackings(body: string, trackingRe: RegExp, carrierRe: RegExp | null): { carrier: Carrier; trackingNo: string }[] {
  const carriers = carrierRe ? [...body.matchAll(carrierRe)] : [];
  const out: { carrier: Carrier; trackingNo: string }[] = [];
  for (const m of body.matchAll(trackingRe)) {
    const no = normalizeTracking(m[2] ?? "");
    if (!isTrackingNo(no)) continue;
    let name = m[1]?.trim() ?? "";
    if (!name) {
      const before = carriers.filter((c) => (c.index ?? 0) < (m.index ?? 0)).pop();
      name = before?.[1] ?? "";
    }
    if (!out.some((o) => o.trackingNo === no)) out.push({ carrier: carrierFrom(name), trackingNo: no });
  }
  return out;
}

function shipped(
  parser: string,
  supplierName: string,
  text: string,
  orderRe: RegExp,
  trackingRe: RegExp,
  carrierRe: RegExp | null,
): ParsedShippingMail {
  const events: MailEvent[] = [];
  const issues: string[] = [];
  const orders = byOrder(text, orderRe);
  if (orders.length === 0) issues.push("注文番号が読み取れませんでした。");
  for (const o of orders) {
    const ts = trackings(o.body, trackingRe, carrierRe);
    if (ts.length === 0) issues.push(`注文 ${o.orderNo} の追跡番号が読み取れませんでした。`);
    for (const t of ts) {
      if (!events.some((e) => e.orderNo === o.orderNo && e.trackingNo === t.trackingNo)) {
        events.push({ orderNo: o.orderNo, event: "shipped", ...t });
      }
    }
  }
  return { parser, supplierName, events, issues };
}

// ---------------------------------------------------------------------
// ドスパラ（「ドスパラWEBサイトより -発送のご案内-」）
//   注文番号： EC0000000000
//   （商品）
//   送り状番号 ヤマト運輸 [ 000000000000 ]
// ---------------------------------------------------------------------
function parseDospara(text: string): ParsedShippingMail | null {
  if (!/dospara|ドスパラ/i.test(text) || !/送り状番号/.test(text) || !/出荷|発送/.test(text)) return null;
  return shipped(
    "dospara",
    "ドスパラ",
    text,
    /(?:^|\n)[ \t]*注文番号\s*:\s*([A-Z]{2}\d{6,20})/g,
    /送り状番号[ \t]*([^\s\[\d][^\[\n]*?)?[ \t]*\[\s*([0-9A-Za-z-]{6,40})\s*\]/g,
    null,
  );
}

// ---------------------------------------------------------------------
// アプライドネット（「商品出荷のご案内：アプライドネット」）
//   運送会社：ヤマト運輸
//   送り状番号：000000000000
//   注文番号:P000000000000000000   ← 送り状番号より後に書いてある
// ---------------------------------------------------------------------
function parseApplied(text: string): ParsedShippingMail | null {
  if (!/applied-net|アプライド/i.test(text) || !/送り状番号\s*:/.test(text)) return null;
  const orderNo = text.match(/(?:^|\n)[ \t]*注文番号\s*:\s*([A-Z]?\d{6,25})/)?.[1];
  // 注文番号が追跡番号より後に書いてあるので、区切らずに読む
  const ts = trackings(text, /送り状番号\s*:\s*()([0-9A-Za-z-]{6,40})/g, /運送会社\s*:\s*([^\n]+)/g);
  const issues: string[] = [];
  if (!orderNo) issues.push("注文番号が読み取れませんでした。");
  if (ts.length === 0) issues.push("追跡番号が読み取れませんでした。");
  return {
    parser: "applied",
    supplierName: "アプライドネット",
    events: orderNo ? ts.map((t) => ({ orderNo: orderNo.toUpperCase(), event: "shipped" as const, ...t })) : [],
    issues,
  };
}

// ---------------------------------------------------------------------
// ソフマップ・ドットコム（「(No.000000000) ご注文の商品を発送しました。」）
//   ＜ご注文番号＞
//     000000000
//   配送会社：佐川急便 000000000000
// ---------------------------------------------------------------------
function parseSofmap(text: string): ParsedShippingMail | null {
  if (!/sofmap|ソフマップ/i.test(text) || !/発送/.test(text) || !/配送会社\s*:/.test(text)) return null;
  return shipped(
    "sofmap",
    "ソフマップ",
    text,
    /<ご注文番号>\s*(\d{6,15})/g,
    /配送会社\s*:\s*([^\s\d][^\n\d]*?)\s+([0-9][0-9-]{5,39})/g,
    null,
  );
}

// ---------------------------------------------------------------------
// コジマネット（「【コジマネット】ご注文商品の出荷準備が整いました」）
//   [ご注文番号] 0000000000000
//   [配送会社] 佐川急便（宅配）
//   [追跡番号] 000000000000
// ---------------------------------------------------------------------
function parseKojima(text: string): ParsedShippingMail | null {
  if (!/kojima|コジマ/i.test(text) || !/\[追跡番号\]/.test(text)) return null;
  return shipped(
    "kojima",
    "コジマ",
    text,
    /\[ご注文番号\]\s*(\d{6,20})/g,
    /\[追跡番号\]\s*()([0-9A-Za-z-]{6,40})/g,
    /\[配送会社\]\s*([^\n]+)/g,
  );
}

// ---------------------------------------------------------------------
// Joshin web（「[Joshin web] 商品出荷のご案内」）
//   ご注文番号【00000000】
//   宅配会社：ヤマト運輸
//   伝票番号：000000000000,000000000000   ← 何個口かは「,」で並ぶ
// ---------------------------------------------------------------------
function parseJoshin(text: string): ParsedShippingMail | null {
  if (!/joshin/i.test(text) || !/伝票番号\s*:/.test(text)) return null;
  const orderNo =
    text.match(/ご注文番号\s*:?\s*【\s*(\d{5,15})\s*】/)?.[1] ?? text.match(/お問い合わせ番号\s*:\s*(\d{5,15})/)?.[1] ?? null;
  const carriers = [...text.matchAll(/宅配会社\s*:\s*([^\n]+)/g)];
  const events: MailEvent[] = [];
  for (const m of text.matchAll(/伝票番号\s*:\s*([0-9A-Za-z, 、\t-]+)/g)) {
    const name = carriers.filter((c) => (c.index ?? 0) < (m.index ?? 0)).pop()?.[1] ?? "";
    for (const raw of m[1].split(/[,、\s]+/)) {
      const no = normalizeTracking(raw);
      if (orderNo && isTrackingNo(no) && !events.some((e) => e.trackingNo === no)) {
        events.push({ orderNo, event: "shipped", carrier: carrierFrom(name), trackingNo: no });
      }
    }
  }
  const issues: string[] = [];
  if (!orderNo) issues.push("注文番号が読み取れませんでした。");
  else if (events.length === 0) issues.push("追跡番号が読み取れませんでした。");
  return { parser: "joshin", supplierName: "Joshin", events, issues };
}

// ---------------------------------------------------------------------
// Amazon.co.jp（「配達済み: 「○○」N点」）
//   荷物は配達済みです!
//   注文番号 249-0000000-0000000
// 注文のメール（「注文済み 発送済み 配達中 配達済み」の進み具合の表示がある）とまちがえないよう、
// 「荷物は配達済み」「お届け済み」の文があるものだけを配達済みとして読む。
// ---------------------------------------------------------------------
function parseAmazonDelivered(text: string): ParsedShippingMail | null {
  if (!/amazon\.co\.jp/i.test(text) || !/荷物は配達済み|お届け済み/.test(text)) return null;
  const orderNos = [...new Set([...text.matchAll(/注文番号\s*[:#]?\s*(\d{3}-\d{7}-\d{7})/g)].map((m) => m[1]))];
  return {
    parser: "amazon",
    supplierName: "Amazon",
    events: orderNos.map((orderNo) => ({ orderNo, event: "delivered" as const, carrier: null, trackingNo: null })),
    issues: orderNos.length === 0 ? ["注文番号が読み取れませんでした。"] : [],
  };
}

const PARSERS = [parseAmazonDelivered, parseDospara, parseJoshin, parseApplied, parseSofmap, parseKojima];

/** 対応しているショップの一覧（画面の説明用） */
export const SHIPPING_MAIL_SHOPS = ["ドスパラ", "Joshin web", "ソフマップ", "コジマネット", "アプライドネット"];
export const DELIVERED_MAIL_SHOPS = ["Amazon.co.jp"];

/** 発送・配達のメールを読む。発送・配達のメールでなければ null（注文確認メールとして読むかは呼ぶ側が決める） */
export function parseShippingMail(raw: string): ParsedShippingMail | null {
  const text = normalizeMailText(raw);
  for (const parse of PARSERS) {
    const r = parse(text);
    if (r) return r;
  }
  return null;
}
