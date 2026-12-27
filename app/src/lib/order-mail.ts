// ショップの注文確認メールを読んで、仕入れの下書きの項目にする。DBを使わないので、そのままテストできる。
// ショップごとにメールの形が決まっているので、形に合わせて読む（AIは使わない）。
// 金額は読み取ったあとにプログラムで検算し、合わないところは「気になる点」として残す（ルール5）。

import type { PaymentMethod } from "@/lib/purchase-calc";

export type ParsedLine = {
  description: string;
  qty: number;
  /** 税込の単価（メールに書いてあれば） */
  unitPrice: number | null;
  /** 税込の金額（数量×単価） */
  lineTotal: number;
  /** item = 商品、fee = 送料・手数料など */
  kind: "item" | "fee";
  /** 型番の対応を覚える鍵（ショップの商品番号など。なければ商品名を使う） */
  key?: string;
  /** AI の見立て：PC の部品か・種類・メーカー・型番（後仕入れの自動化。なければ仕分けの仕事で決める） */
  hint?: LineHint;
};

export const PART_CATEGORIES = ["cpu", "gpu", "motherboard", "memory", "ssd", "psu", "cooler", "case", "fan", "os", "other"] as const;
export type PartCat = (typeof PART_CATEGORIES)[number];
export type LineHint = { isPart: boolean; category: PartCat; maker: string | null; modelNo: string | null };

export type ParsedOrder = {
  parser: string;
  /** core.suppliers の名前 */
  supplierName: string;
  orderNo: string | null;
  orderedOn: string | null;
  paymentMethod: PaymentMethod | null;
  total: number | null;
  /** メールに書いてある「うち消費税」（なければ null。確定のときに合計から計算する） */
  tax: number | null;
  lines: ParsedLine[];
  issues: string[];
};

const yenNum = (s: string) => Number(s.replace(/,/g, ""));

function paymentFrom(text: string): PaymentMethod | null {
  if (/カード|card/i.test(text)) return "card";
  if (/振込|振り込み/.test(text)) return "bank";
  if (/代引|代金引換/.test(text)) return "cod";
  if (/現金/.test(text)) return "cash";
  return text.trim() ? "other" : null;
}

/** 明細と合計を検算して、気になる点を足す（ローカルLLMが読んだ注文も、ここで同じように検算する） */
export function checkParsedOrder(order: ParsedOrder): ParsedOrder {
  const issues = [...order.issues];
  if (!order.orderNo) issues.push("注文番号が読み取れませんでした。");
  if (!order.orderedOn) issues.push("注文日が読み取れませんでした。");
  if (order.lines.filter((l) => l.kind === "item").length === 0) issues.push("商品の明細が読み取れませんでした。");
  order.lines.forEach((l, i) => {
    if (l.unitPrice !== null && l.unitPrice * l.qty !== l.lineTotal) {
      issues.push(`${i + 1}行目：単価×数量（${l.unitPrice}×${l.qty}）が金額（${l.lineTotal}円）と合いません。`);
    }
  });
  const sum = order.lines.reduce((s, l) => s + l.lineTotal, 0);
  if (order.total === null) issues.push("合計金額が読み取れませんでした。");
  else if (sum !== order.total) {
    issues.push(`明細の合計（${sum.toLocaleString()}円）がメールの合計（${order.total.toLocaleString()}円）と合いません。値引きやポイントの行がないか確かめてください。`);
  }
  if (order.tax !== null && order.total !== null && order.tax > order.total) {
    issues.push("うち消費税が合計より大きくなっています。");
  }
  return { ...order, issues };
}

// ---------------------------------------------------------------------
// ドスパラ（「ドスパラWEBサイトより -ご注文確定のお知らせ-」「ご注文を承りました」）
//   【ご注文番号】 EC0000000000
//   【受注日】 2026/10/30     ← 「承りました」では【ご注文日】
//   【お支払方法】 ○○カード 1回
//   【ご注文明細】
//   1 商品名
//   単価：7,480円 数量：30個 金額：224,400円
//   税込金額： 279,900円
// ---------------------------------------------------------------------
function parseDospara(text: string): ParsedOrder | null {
  if (!/ドスパラ|dospara/i.test(text) || !/【ご注文番号】/.test(text)) return null;

  const orderNo = text.match(/【ご注文番号】\s*([A-Z0-9-]{5,30})/)?.[1] ?? null;
  const d = text.match(/【(?:受注日|ご注文日)】\s*(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  const orderedOn = d ? `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}` : null;
  const payment = text.match(/【お支払方法】\s*([^\n]*)/)?.[1] ?? "";

  const lines: ParsedLine[] = [];
  const rows = text.split("\n").map((r) => r.trim());
  const start = rows.findIndex((r) => r.startsWith("【ご注文明細】"));
  const PRICE = /単価\s*:\s*([\d,]+)\s*円\s*数量\s*:\s*(\d+)\s*個?\s*金額\s*:\s*([\d,]+)\s*円/;
  if (start >= 0) {
    for (let i = start + 1; i < rows.length; i++) {
      if (/^-{5,}/.test(rows[i]) || /税込金額/.test(rows[i])) break;
      const head = rows[i].match(/^(\d{1,3})\s+(.+)$/);
      if (!head) continue;
      // 価格は同じ行か、次の空でない行にある
      let price = head[2].match(PRICE);
      let name = head[2];
      if (price) name = head[2].slice(0, price.index).trim();
      else {
        let j = i + 1;
        while (j < rows.length && rows[j] === "") j++;
        price = rows[j]?.match(PRICE) ?? null;
        if (price) i = j;
      }
      if (!price) continue;
      lines.push({
        description: name,
        unitPrice: yenNum(price[1]),
        qty: Number(price[2]),
        lineTotal: yenNum(price[3]),
        kind: "item",
      });
    }
  }
  for (const m of text.matchAll(/(送料|代引き?手数料|決済手数料|手数料)\s*:?\s*([\d,]+)\s*円/g)) {
    const amount = yenNum(m[2]);
    if (amount > 0 && !lines.some((l) => l.kind === "fee" && l.description === m[1])) {
      lines.push({ description: m[1], qty: 1, unitPrice: amount, lineTotal: amount, kind: "fee" });
    }
  }
  // 税込金額。印刷やコピーで行が崩れて金額が前後の行に移ることがあるので、そのときは隣の行も見る
  let t = text.match(/税込金額[^\d\n]{0,20}([\d,]+)\s*円/);
  // 「ご注文を承りました」には「お支払金額」「ご注文金額」もある
  t ??= text.match(/(?:お支払金額|ご注文金額)\s*:?\s*([\d,]+)\s*円/);
  if (!t) {
    const at = rows.findIndex((r) => r.startsWith("税込金額"));
    for (const r of at >= 0 ? [rows[at - 1], rows[at + 1]] : []) {
      const near = r?.match(/([\d,]+)\s*円(?!.*円)/);
      if (near) {
        t = near;
        break;
      }
    }
  }

  return checkParsedOrder({
    parser: "dospara",
    supplierName: "ドスパラ",
    orderNo,
    orderedOn,
    paymentMethod: paymentFrom(payment),
    total: t ? yenNum(t[1]) : null,
    tax: null,
    lines,
    issues: [],
  });
}

// ---------------------------------------------------------------------
// Joshin web（「[Joshin web] ご注文承りました」）
//   ■ご注文内容
//   ご注文日:2026年 01月 18日
//   商品番号:0000000000000
//   商品名:○○○
//   型番:ABC-123
//   数量:8 / 単価:¥14,980 / 金額:¥119,840
//   配送料:¥0
//   合計 ¥ : 119,840
//   うち消費税 ¥ :( 10,894)
//   ■お支払い方法
//   クレジットカード
//   ご注文番号:【66447416】
// ---------------------------------------------------------------------
function parseJoshin(text: string): ParsedOrder | null {
  // 「商品出荷のご案内」にも「■ご注文内容のご確認」があるので、伝票番号のあるメールは読まない（発送のメールとして読む）
  if (!/Joshin/i.test(text) || !/■ご注文内容/.test(text) || /伝票番号\s*:/.test(text)) return null;

  const orderNo = text.match(/ご注文番号\s*:\s*【?\s*(\d{5,15})\s*】?/)?.[1] ?? text.match(/お問い合わせ番号\s*:\s*(\d{5,15})/)?.[1] ?? null;
  const d = text.match(/ご注文日\s*:\s*(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  const orderedOn = d ? `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}` : null;
  const payment = text.match(/(?:^|\n)\s*■?\s*お支払い?方法\s*\n\s*([^\n]+)/)?.[1] ?? "";

  // 商品は「商品番号」または「商品名」から次の商品までのまとまり
  const lines: ParsedLine[] = [];
  const rows = text.split("\n").map((r) => r.trim());
  let cur: { no?: string; name?: string; model?: string; qty?: number; unit?: number; amount?: number } | null = null;
  const flush = () => {
    if (cur?.name && cur.qty && cur.amount !== undefined) {
      lines.push({
        description: cur.model ? `${cur.name}（型番 ${cur.model}）` : cur.name,
        qty: cur.qty,
        unitPrice: cur.unit ?? null,
        lineTotal: cur.amount,
        kind: "item",
        key: cur.no ? `joshin:${cur.no}` : undefined,
      });
    }
    cur = null;
  };
  for (const r of rows) {
    let m: RegExpMatchArray | null;
    if ((m = r.match(/商品番号\s*:\s*(\S+)/))) {
      flush();
      cur = { no: m[1] };
    } else if ((m = r.match(/^商品名\s*:\s*(.+)$/))) {
      if (cur?.name) flush();
      cur = { ...(cur ?? {}), name: m[1].trim() };
    } else if (cur && (m = r.match(/^型番\s*:\s*(\S+)/))) cur.model = m[1];
    else if (cur && (m = r.match(/^数量\s*:\s*(\d+)/))) cur.qty = Number(m[1]);
    else if (cur && (m = r.match(/^単価\s*:\s*¥?\s*([\d,]+)/))) cur.unit = yenNum(m[1]);
    else if (cur && (m = r.match(/^金額\s*:\s*¥?\s*([\d,]+)/))) {
      cur.amount = yenNum(m[1]);
      flush();
    } else if (/商品小計/.test(r)) flush();
  }
  flush();

  for (const m of text.matchAll(/(配送料|送料|代引き?手数料)\s*:\s*¥?\s*([\d,]+)/g)) {
    const amount = yenNum(m[2]);
    if (amount > 0) lines.push({ description: m[1], qty: 1, unitPrice: amount, lineTotal: amount, kind: "fee" });
  }

  const tax = text.match(/うち消費税\s*¥?\s*:?\s*\(?\s*¥?\s*([\d,]+)/)?.[1];
  const issues: string[] = [];
  const points = text.match(/ポイント・割引クーポンでの\s*\n?\s*お支払い計\s*:\s*¥?\s*([\d,]+)/)?.[1];
  // 合計。行が崩れて読めなければ「今回お支払い予定金額」＋ポイントの分を使う
  const payNow = text.match(/予定金額\s*:\s*¥?\s*([\d,]+)/)?.[1];
  const totalText = text.match(/(?:^|\n)\s*合計\s*¥?\s*:?\s*¥?\s*([\d,]+)/)?.[1];
  const total = totalText
    ? yenNum(totalText)
    : payNow
      ? yenNum(payNow) + (points ? yenNum(points) : 0)
      : null;
  if (points && yenNum(points) > 0) {
    issues.push(`ポイント・クーポンを ${yenNum(points).toLocaleString()}円 使っています。仕入れの金額の扱いを確かめてください。`);
  }

  return checkParsedOrder({
    parser: "joshin",
    supplierName: "Joshin",
    orderNo,
    orderedOn,
    paymentMethod: paymentFrom(payment),
    total,
    tax: tax ? yenNum(tax) : null,
    lines,
    issues,
  });
}

// ---------------------------------------------------------------------
// Amazon.co.jp（「注文済み: 「○○」N点…」）
//   注文番号 249-0000000-0000000
//   商品名（途中で「...」と切れている）
//   数量: 5
//   ¥33,657          ← 1個あたりの単価
//   合計 ¥237,879
// 1通に注文が2つ以上入っていることがある（注文番号ごとに明細と「合計」がある）。そのときは注文ごとに分ける。
// 同じ注文番号がお届け日ごとに何度も出てくるので、同じ番号のところはまとめる。
// 商品名が途中までなので、似た商品を取りちがえないよう、確定のときに型番を確かめてもらう。
// 注文日は本文にないので、Gmail の受信日（あれば）を使う。
// ---------------------------------------------------------------------
const AMAZON_ORDER_NO = /注文番号\s*[:#]?\s*(\d{3}-\d{7}-\d{7})/g;

function amazonLines(text: string): ParsedLine[] {
  const rows = text.split("\n").map((r) => r.trim()).filter((r) => r !== "");
  const lines: ParsedLine[] = [];
  for (let i = 0; i < rows.length; i++) {
    const q = rows[i].match(/^数量\s*:\s*(\d+)$/);
    if (!q) continue;
    // 商品名は「数量」の前の行。表示のしかたで、名前の続きが「数量」と単価の間に入ることがある
    let name = rows[i - 1] ?? "";
    let price: RegExpMatchArray | null = null;
    for (let j = i + 1; j < Math.min(rows.length, i + 4); j++) {
      price = rows[j].match(/^¥\s*([\d,]+)$/);
      if (price) break;
      name = `${name} ${rows[j]}`;
    }
    if (!name || !price) continue;
    const qty = Number(q[1]);
    const unit = yenNum(price[1]);
    lines.push({ description: name.replace(/\s+/g, " "), qty, unitPrice: unit, lineTotal: unit * qty, kind: "item" });
  }
  return lines;
}

function parseAmazon(text: string): ParsedOrder[] | null {
  if (!/amazon\.co\.jp/i.test(text) || !/注文番号/.test(text)) return null;

  const d = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  const orderedOn = d ? `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}` : null;

  // 注文番号ごとに本文を分ける（番号が読めなければ全体を1つの注文として読む）
  const hits = [...text.matchAll(AMAZON_ORDER_NO)];
  const parts = new Map<string | null, string>();
  if (hits.length === 0) parts.set(null, text);
  hits.forEach((m, i) => {
    const seg = text.slice(m.index, i + 1 < hits.length ? hits[i + 1].index : undefined);
    parts.set(m[1], `${parts.get(m[1]) ?? ""}\n${seg}`);
  });

  return [...parts.entries()].map(([orderNo, body]) => {
    const lines = amazonLines(body);
    const total = body.match(/(?:^|\n)\s*(?:ご請求額|注文の合計|合計)\s*:?\s*¥\s*([\d,]+)/)?.[1];
    const issues: string[] = [];
    if (lines.some((l) => /(\.\.\.|…)$/.test(l.description))) {
      issues.push("Amazon のメールは商品名が途中までしか書かれていません。容量ちがいなど似た商品を取りちがえないよう、型番をよく確かめてください。");
    }
    if (orderedOn) issues.push("注文日はメールの日付から入れました。ちがっていたら直してください。");
    if (parts.size > 1) issues.push(`このメールには注文が${parts.size}つ入っていたので、注文ごとに下書きを分けました。`);
    return checkParsedOrder({
      parser: "amazon",
      supplierName: "Amazon",
      orderNo,
      orderedOn,
      paymentMethod: null,
      total: total ? yenNum(total) : null,
      tax: null,
      lines,
      issues,
    });
  });
}

// ---------------------------------------------------------------------
// ソフマップ・ドットコム（「(No.000000000) お申込ありがとうございます。」）
//   ＜お支払い方法＞ ＜お支払い回数＞
//    クレジットカード 翌月１回払い
//   ＜ご注文番号＞
//     000000000
//   ＜商 品 名＞             ＜数量＞
//   ・(新品) 商品名（途中で「…」と切れることがある） 1個
//   ご注文合計額 13,980円
// 商品ごとの金額は書いていない。商品が1つなら合計（送料などを除く）をその商品の金額にする。
// 2つ以上なら分けられないので、気になる点に残す（確定できないので「仕入れを登録」から手で）。
// 注文日は本文にないので、メールを受け取った日を使う（呼ぶ側）。
// ---------------------------------------------------------------------
function parseSofmap(text: string): ParsedOrder | null {
  if (!/sofmap|ソフマップ/i.test(text) || !/<ご注文番号>/.test(text) || !/<商\s*品\s*名>/.test(text)) return null;
  if (/配送会社\s*:|発送しました/.test(text)) return null; // 発送のメールとして読む

  const orderNo = text.match(/<ご注文番号>\s*(\d{6,15})/)?.[1] ?? null;
  const payment = text.match(/<お支払い?方法>[^\n]*\n\s*([^\n]+)/)?.[1] ?? "";
  const rows = text.split("\n").map((r) => r.trim());
  const items: { name: string; qty: number }[] = [];
  for (const r of rows) {
    const m = r.match(/^・\s*(.+?)\s+(\d+)\s*個$/);
    if (m) items.push({ name: m[1].replace(/^\((?:新品|中古)\)\s*/, ""), qty: Number(m[2]) });
  }
  const fees: ParsedLine[] = [];
  for (const m of text.matchAll(/(送料|代引き?手数料|決済手数料)\s*:?\s*([\d,]+)\s*円/g)) {
    const amount = yenNum(m[2]);
    if (amount > 0) fees.push({ description: m[1], qty: 1, unitPrice: amount, lineTotal: amount, kind: "fee" });
  }
  const totalText = text.match(/ご注文合計額\s*:?\s*([\d,]+)\s*円/)?.[1] ?? text.match(/お支払い総額\s*:?\s*([\d,]+)\s*円/)?.[1];
  const total = totalText ? yenNum(totalText) : null;

  const issues: string[] = [];
  const feeSum = fees.reduce((s, f) => s + f.lineTotal, 0);
  let lines: ParsedLine[];
  if (items.length === 1 && total !== null && total - feeSum >= 0) {
    lines = [{ description: items[0].name, qty: items[0].qty, unitPrice: null, lineTotal: total - feeSum, kind: "item" }];
  } else {
    lines = items.map((i) => ({ description: i.name, qty: i.qty, unitPrice: null, lineTotal: 0, kind: "item" as const }));
    if (items.length > 1) {
      issues.push("ソフマップのメールには商品ごとの金額が書いてありません。この下書きは確定できないので、「仕入れを登録」から手で登録してください。");
    }
  }
  if (lines.some((l) => /\.\.\.$/.test(l.description))) {
    issues.push("商品名が途中までしか書かれていません。型番をよく確かめてください。");
  }
  return checkParsedOrder({
    parser: "sofmap",
    supplierName: "ソフマップ",
    orderNo,
    orderedOn: null,
    paymentMethod: paymentFrom(payment),
    total,
    tax: null,
    lines: [...lines, ...fees],
    issues,
  });
}

// ---------------------------------------------------------------------
// アプライドネット（「【アプライドネット】ご注文ありがとうございました。」自動返信）
//   ご注文日:2026-11-24 (11:42:42)
//   注文番号:P000000000000000000
//   ※ 商品名 : 商品名（長いと次の行に続く）
//   ※ 商品コード : 0000-0000000000000-ds
//   ※ 小計 : 6,450円 X 2個 = 12,900円 (税込)
//   ※ 送料 : 0円
//   注文合計額 : 12,900円
//   ■決済情報
//   クレジットカード
// ---------------------------------------------------------------------
function parseApplied(text: string): ParsedOrder | null {
  if (!/applied-net|アプライド/i.test(text) || !/※\s*商品名/.test(text) || /送り状番号\s*:/.test(text)) return null;

  const orderNo = text.match(/(?:^|\n)[ \t]*注文番号\s*:\s*([A-Z]?\d{6,25})/)?.[1] ?? null;
  const d = text.match(/ご注文日\s*:\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  const orderedOn = d ? `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}` : null;
  const payment = text.match(/■\s*決済情報\s*\n\s*([^\n]+)/)?.[1] ?? "";

  const lines: ParsedLine[] = [];
  const blocks = text.split(/※\s*商品名\s*:?/).slice(1);
  for (const b of blocks) {
    const code = b.match(/※\s*商品コード\s*:\s*(\S+)/)?.[1];
    const name = b.split(/※\s*商品コード|※\s*小計/)[0].replace(/\s+/g, " ").trim();
    // 小計の行は「6,450円 X 2個 = 12,900円」。印刷で単位が前の行にずれても読めるようにする
    const sub = b.match(/※\s*小計[^\d]{0,40}?([\d,]+)\s*円?\s*[X×x*]\s*(\d+)\s*個?\s*=\s*([\d,]+)/);
    if (!name || !sub) continue;
    lines.push({
      description: name.slice(0, 200),
      qty: Number(sub[2]),
      unitPrice: yenNum(sub[1]),
      lineTotal: yenNum(sub[3]),
      kind: "item",
      key: code ? `applied:${code}` : undefined,
    });
  }
  const fee = text.match(/※\s*送料\s*:\s*([\d,]+)\s*円/)?.[1];
  if (fee && yenNum(fee) > 0) lines.push({ description: "送料", qty: 1, unitPrice: yenNum(fee), lineTotal: yenNum(fee), kind: "fee" });
  const totalText = text.match(/注文合計額\s*:\s*([\d,]+)\s*円?/)?.[1] ?? text.match(/お支払い?金額[^\d\n]{0,10}:\s*([\d,]+)/)?.[1];

  return checkParsedOrder({
    parser: "applied",
    supplierName: "アプライドネット",
    orderNo,
    orderedOn,
    paymentMethod: paymentFrom(payment),
    total: totalText ? yenNum(totalText) : null,
    tax: null,
    lines,
    issues: ["アプライドネットの注文のメールは自動返信です（お店の確定前）。送料などの最終金額が変わっていないか、出荷のメールで確かめてください。"],
  });
}

const PARSERS: ((text: string) => ParsedOrder | ParsedOrder[] | null)[] = [parseDospara, parseJoshin, parseAmazon, parseSofmap, parseApplied];

// 読めなかったメールのうち、対応しているショップの注文・発送のメールらしいもの（ショップがメールの形を変えたかもしれない）を見つける
const SHOP_MARKERS: [string, RegExp][] = [
  ["ドスパラ", /dospara|ドスパラ/i],
  ["Joshin web", /joshin/i],
  ["Amazon.co.jp", /amazon\.co\.jp/i],
  ["ソフマップ", /sofmap|ソフマップ/i],
  ["コジマネット", /kojima|コジマ/i],
  ["アプライドネット", /applied-net|アプライド/i],
];
const ORDER_WORDS =
  /ご注文を?(?:承り|ありがとう|確定)|お申込み?ありがとう|注文済み|出荷(?:の|いたし|致し|準備|しました)|発送(?:の|いたし|致し|しました|済み)|配達済み|伝票番号|送り状番号|追跡番号/;

/** 対応しているショップの注文・発送のメールらしければ、そのショップの名前（読めなかったときに、形が変わったかを知らせるため） */
export function looksLikeShopMail(raw: string): string | null {
  const text = normalizeMailText(raw);
  if (!ORDER_WORDS.test(text)) return null;
  return SHOP_MARKERS.find(([, re]) => re.test(text))?.[0] ?? null;
}

/** 決まったショップでなくても、注文・発送のメールらしいか（AI に読ませるか）。広告・お知らせは読ませない */
export function looksLikeAnyOrderMail(raw: string): boolean {
  const text = normalizeMailText(raw);
  const order = /(ご?注文(内容|番号|の確認|を受け付け|を承り|確定)|ご購入|お買い上げ|発送(の|しました|いたしました|完了)|出荷(の|しました|いたしました|完了)|配達(完了|しました)|お届け(予定|しました))/.test(text);
  const detail = /(合計|小計|お支払い?金額|金額|数量|追跡番号|お問い?合わせ番号|伝票番号)/.test(text);
  return order && detail;
}

/**
 * 自社の商品を、Amazon（FBA）がお客様へ発送した知らせか（出品者に届く「以下の完了した注文商品は、Amazon.co.jp によって次の発送先に発送されました」）。
 * 自社が Amazon で買ったときのメールと同じ形の注文番号・追跡番号が入っているので、文で見分ける
 */
export function isFbaSaleNotice(raw: string): boolean {
  return /以下の完了した注文商品は.{0,100}によって.{0,20}発送/.test(normalizeMailText(raw).replace(/\s+/g, ""));
}

/** メールに書いてある Amazon の注文番号（3-7-7 桁） */
export function amazonOrderNos(raw: string): string[] {
  return [...new Set([...normalizeMailText(raw).matchAll(/(?<![\d-])\d{3}-\d{7}-\d{7}(?![\d-])/g)].map((m) => m[0]))];
}

/** メールの送り主のドメイン（From の @ より後ろ。決まったショップでないときのショップの名前に使う） */
export function senderDomain(from: string): string | null {
  const m = /@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/.exec(from);
  return m ? m[1].toLowerCase().slice(0, 90) : null;
}

/**
 * 本当の送り主。Google グループ（support@ など）を通ったメールは、From がグループのアドレス（自社のドメイン）に
 * 書き換わることがあるので、そのときは元の送り主（X-Original-From、なければ Reply-To）を使う
 */
export function originalSender(header: (name: string) => string, ownDomain: string): string {
  const from = header("from");
  if (senderDomain(from) !== ownDomain.toLowerCase()) return from;
  return [header("x-original-from"), header("reply-to")].find((h) => senderDomain(h)) ?? from;
}

const PERSONAL_DOMAINS =
  /^(marketplace\.amazon\.co\.jp|gmail\.com|googlemail\.com|icloud\.com|me\.com|(outlook|hotmail|live)\.(com|jp)|yahoo\.(co\.jp|com)|ymail\.ne\.jp|docomo\.ne\.jp|ezweb\.ne\.jp|au\.com|(i\.)?softbank\.(ne\.)?jp)$/;

/** お客様かもしれない送り主か（Amazon の購入者のメッセージ・個人がよく使うメールのドメイン） */
export function isPersonalSender(from: string): boolean {
  return PERSONAL_DOMAINS.test(senderDomain(from) ?? "");
}

/** 対応しているショップの一覧（画面の説明用） */
export const SUPPORTED_SHOPS = ["ドスパラ", "Joshin web", "Amazon.co.jp", "ソフマップ", "アプライドネット"];

/** メールの文字をそろえる（全角→半角など）。右から左の向きを指定する見えない文字（Amazon のメールに入っている）も取る */
export function normalizeMailText(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "");
}

/** 注文確認メールの本文を読む。1通に注文が2つ以上あれば注文ごとに返す。対応していないショップなら空 */
export function parseOrderMails(raw: string): ParsedOrder[] {
  const text = normalizeMailText(raw);
  for (const parse of PARSERS) {
    const r = parse(text);
    if (r) return Array.isArray(r) ? r : [r];
  }
  return [];
}

/** 注文確認メールの本文を読む（最初の注文だけ）。対応していないショップなら null */
export function parseOrderMail(raw: string): ParsedOrder | null {
  return parseOrderMails(raw)[0] ?? null;
}

/** ショップの商品名をそろえて、型番との対応を覚えるときの鍵にする */
export function itemKey(description: string): string {
  return description.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 300);
}

/**
 * 金額を数量で割り切れないとき（Amazon のメールは金額だけが書いてある）、
 * 単価が1円ちがう2行に分けて、合計がぴったり合うようにする。例: 33,657円 ÷ 5 → 6,731円×3 ＋ 6,732円×2
 */
export function splitLineTotal(lineTotal: number, qty: number): { qty: number; unitPrice: number }[] {
  if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(qty) || qty < 1 || lineTotal < 0) {
    throw new Error("金額と数量が正しくありません");
  }
  const base = Math.floor(lineTotal / qty);
  const extra = lineTotal - base * qty; // 1円多くする個数
  const parts = [{ qty: qty - extra, unitPrice: base }];
  if (extra > 0) parts.push({ qty: extra, unitPrice: base + 1 });
  return parts.filter((p) => p.qty > 0);
}
