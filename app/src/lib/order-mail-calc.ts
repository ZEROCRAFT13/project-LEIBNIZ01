// 直販のお客様へのメールの文面（DB・通信なし。仕様書 F16）。
// 送るのは、人がボタンを押したときだけ（CLAUDE.md ルール4）。文面を変えたら MAIL_TEXT_VERSION を上げる。
// 代表が画面で文面を確かめて、この版を認めるまでは送らない（lib/order-notices.ts の mailTextApproved）

export const MAIL_TEXT_VERSION = 1;
export type OrderMailKind = "confirmed" | "shipped" | "notice";
export const orderMailLabel: Record<OrderMailKind, string> = { confirmed: "注文確定", shipped: "発送のお知らせ", notice: "ご注文についてのお知らせ" };

export type OrderMailData = {
  brand: string;
  url: string;
  orderNo: string;
  /** YYYY-MM-DD */
  orderedOn: string;
  items: { name: string; qty: number }[];
  total: number;
  shipBy: string | null;
  carrier: string | null;
  trackingNos: string[];
  notice: string | null;
};

const FOOT = [
  "",
  "このページは、リンクを知っている方ならどなたでも開けます。ほかの方にお渡しにならないようお願いいたします。",
  "ご質問も、上のページからお送りください。このメールに返信していただいても、お答えできないことがあります。",
  "お心当たりがない場合は、このメールを破棄してください。",
];

export function orderMail(kind: OrderMailKind, d: OrderMailData): { subject: string; body: string } {
  const no = `ご注文番号：${d.orderNo}`;
  const items = d.items.map((i) => `商品：${i.name}　${i.qty}台`);
  if (kind === "confirmed") {
    return {
      subject: `【${d.brand}】ご注文を承りました（ご注文番号 ${d.orderNo}）`,
      body: [
        `このたびは ${d.brand} でお買い上げいただき、ありがとうございます。`,
        "ご注文の内容を確かめ、承りました。",
        "",
        no,
        `ご注文日：${d.orderedOn}`,
        ...items,
        `合計（税込）：${d.total.toLocaleString("ja-JP")}円`,
        ...(d.shipBy ? [`発送予定日：${d.shipBy}`] : []),
        "",
        "パーツの引き当てから、組立・検査・発送までの進み具合を、次の専用ページでご覧いただけます。",
        d.url,
        "",
        "発送しましたら、追跡番号をメールでお知らせします。",
        ...FOOT,
      ].join("\n"),
    };
  }
  if (kind === "shipped") {
    return {
      subject: `【${d.brand}】商品を発送しました（ご注文番号 ${d.orderNo}）`,
      body: [
        "お待たせいたしました。ご注文の商品を発送しました。",
        "",
        no,
        ...items,
        ...(d.carrier ? [`運送会社：${d.carrier}`] : []),
        ...d.trackingNos.map((t) => `追跡番号：${t}`),
        "",
        "次の専用ページでも、発送の内容をご覧いただけます。",
        d.url,
        ...FOOT,
      ].join("\n"),
    };
  }
  return {
    subject: `【${d.brand}】ご注文についてのお知らせ（ご注文番号 ${d.orderNo}）`,
    body: ["ご注文の商品について、お知らせがあります。", "", no, "", d.notice ?? "", ...(d.shipBy ? ["", `発送予定日：${d.shipBy}`] : []), "", "進み具合は、次の専用ページでご覧いただけます。", d.url, ...FOOT].join("\n"),
  };
}

/** 文面を確かめるための見本 */
export const sampleMailData = (brand: string): OrderMailData => ({
  brand,
  url: "https://（このシステムのアドレス）/r/order#k=（お客様ごとの鍵）",
  orderNo: "LX-1001",
  orderedOn: "2026-12-01",
  items: [{ name: "ゲーミングPC（見本）", qty: 1 }],
  total: 199800,
  shipBy: "2026-12-15",
  carrier: "ヤマト運輸",
  trackingNos: ["1234-5678-9012"],
  notice: "（ここに、注文の画面で書いたお知らせの文が入ります）",
});
