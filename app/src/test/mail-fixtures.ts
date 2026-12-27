// テスト用の注文確認メール（ショップのメールの形をまねた作り物。氏名・住所・番号はすべて架空: ルール1）

export function dosparaMail(opts: {
  orderNo?: string;
  date?: string;
  items?: { name: string; unit: number; qty: number }[];
  shipping?: number;
  total?: number;
  payment?: string;
}): string {
  const items = opts.items ?? [
    { name: "メーカーC B850 ATX (B850 AM5 ATX)", unit: 24980, qty: 2 },
    { name: "メーカーS NV4-1TB (NVMe Gen4 1TB)", unit: 12980, qty: 3 },
  ];
  const sum = items.reduce((s, i) => s + i.unit * i.qty, 0) + (opts.shipping ?? 0);
  const total = opts.total ?? sum;
  return [
    "ドスパラWEBサイトより -ご注文確定のお知らせ-",
    "noreply-pay@dospara.example",
    "",
    "見本 太郎 様",
    "この度は、ドスパラWEBをご利用頂き、ありがとうございます。",
    "クレジット会社より承認がおりましたので、ご連絡差し上げます。",
    "こちらのメールをもちまして「ご注文確定」となります。",
    "",
    "----------------------------------------------------------------------",
    "■ 注文書",
    "----------------------------------------------------------------------",
    `【ご注文番号】 ${opts.orderNo ?? "EC0000000001"}`,
    `【受注日】 ${opts.date ?? "2026/10/30"}`,
    `【お支払方法】 ${opts.payment ?? "W)ﾐﾎﾝｶｰﾄﾞ(105) 1回"}`,
    "【ご注文明細】",
    ...items.flatMap((it, i) => [
      `${i + 1} ${it.name}`,
      `単価：${it.unit.toLocaleString()}円 数量：${it.qty}個 金額：${(it.unit * it.qty).toLocaleString()}円`,
    ]),
    "-------------------------------------------",
    ...(opts.shipping ? [`送料： ${opts.shipping.toLocaleString()}円`] : []),
    `税込金額：       ${total.toLocaleString()}円`,
    "",
    "【お届け先】 大阪府見本市1-2-3 見本 太郎",
  ].join("\r\n");
}

/** Joshin web の「ご注文承りました」（Gmail で表示したときの文字の形） */
export function joshinMail(opts: {
  orderNo?: string;
  items?: { no: string; name: string; model: string; unit: number; qty: number }[];
  shipping?: number;
  points?: number;
}): string {
  const items = opts.items ?? [
    { no: "4500000000001", name: "メーカーC B850 ATX マザーボード【国内正規品】", model: "B850-ATX", unit: 24980, qty: 2 },
  ];
  const subtotal = items.reduce((s, i) => s + i.unit * i.qty, 0);
  const total = subtotal + (opts.shipping ?? 0);
  const tax = total - Math.round((total * 10) / 11);
  const no = opts.orderNo ?? "66000001";
  return [
    `[Joshin web] ご注文承りました ( お問い合わせ番号 :${no})`,
    "Joshin web 事務局. <auto@joshin.example>",
    "（このメールは配信専用のアドレスで自動配信にてお送りさせていただいております。）",
    "見本太郎様",
    "この度は『Joshin webショップ』をご利用いただきまして、まことにありがとうございます。",
    "■ご注文内容",
    "ご注文日:2026年 01月 18日",
    "--------------------",
    ...items.flatMap((it) => [
      `   商品番号:${it.no}`,
      `      商品名:${it.name}`,
      `         型番:${it.model}`,
      "         在庫:○在庫あり",
      "   出荷目安:最短 1月19日( 月 ) 出荷",
      `         数量:${it.qty}`,
      `         単価:￥${it.unit.toLocaleString()}`,
      `         金額:￥${(it.unit * it.qty).toLocaleString()}`,
      "--------------------",
    ]),
    `   商品小計:￥${subtotal.toLocaleString()}`,
    `      配送料:￥${(opts.shipping ?? 0).toLocaleString()}`,
    "--------------------",
    "====================",
    `   合計 ￥  : ${total.toLocaleString()}`,
    `うち消費税 ￥  :( ${tax.toLocaleString()})`,
    "====================",
    "ポイント・割引クーポンでの",
    `お支払い計:${opts.points ?? 0}`,
    "====================",
    "■お支払い方法",
    "クレジットカード",
    "■ご注文に関するお問い合わせ",
    `ご注文番号:【${no}】`,
    "上新電機株式会社 Joshin web 事務局",
  ].join("\n");
}

/** Amazon.co.jp の「注文済み」（Gmail で表示したときの文字の形。商品名は途中で切れている） */
export function amazonMail(opts: { orderNo?: string; items?: { name: string; unit: number; qty: number }[]; date?: boolean }): string {
  const items = opts.items ?? [
    { name: "メーカーM DDR5-5600 32GB デスクトップPC用 メモ...", unit: 21980, qty: 2 },
    { name: "メーカーS NVMe SSD 1TB Gen4 Internal SSD -...", unit: 12980, qty: 3 },
  ];
  const total = items.reduce((s, i) => s + i.unit * i.qty, 0);
  return [
    `注文済み: 「${items[0].name.slice(0, 20)}...」${items[0].qty}点とさらに${items.slice(1).reduce((s, i) => s + i.qty, 0)}点の商品`,
    `Amazon.co.jp <auto-confirm@amazon.example>${opts.date === false ? "" : "  2026年2月23日 8:15"}`,
    "注文履歴 アカウントサービス 再購入",
    "見本 太郎様、ご注文ありがとうございます。",
    "注文済み 発送済み 配達中 配達済み",
    "明日到着予定",
    "見本太郎 - 大阪府",
    `注文番号 \u202b\u202b\u202c${opts.orderNo ?? "249-0000001-0000001"}`,
    "注文内容の表示と変更",
    ...items.flatMap((it) => [it.name, `数量: ${it.qty}`, `￥${it.unit.toLocaleString()}`]),
    `合計                                ￥${total.toLocaleString()}`,
    "セール商品のお買い物を続ける",
    "-25%   ￥11,199.          -34%   ￥5,290.",
    "©2026 Amazon.com. All rights reserved.",
    "送信者：アマゾンジャパン合同会社",
  ].join("\n");
}

// ---------------------------------------------------------------------
// 発送・配達のメール（ショップのメールの形をまねた作り物。氏名・住所・注文番号・追跡番号はすべて架空）
// ---------------------------------------------------------------------

/** ドスパラ「発送のご案内」（追跡番号は [ ] の中。運送会社は前に書いてある） */
export function dosparaShippedMail(opts: { orderNo?: string; tracking?: string[]; carrier?: string } = {}): string {
  const tracking = opts.tracking ?? ["111122223333"];
  return [
    "ドスパラWEBサイトより -発送のご案内-",
    "tsuhan@dospara.example",
    "この度は、ドスパラをご利用いただき、誠にありがとうございます。",
    "ご注文いただきました商品を、本日出荷いたしましたのでご連絡申し上げます。",
    "※ご確認には「注文番号」「電話番号」「メールアドレス」の入力が必要です。",
    "────────────────────────────────────",
    "■出荷対象商品",
    "────────────────────────────────────",
    `注文番号：　${opts.orderNo ?? "EC0000000001"}`,
    "メーカーC B850 ATX (B850 AM5 ATX)        個 [ 2 ]",
    "メーカーS NV4-1TB (NVMe Gen4 1TB)        個 [ 3 ]",
    ...tracking.map((t) => `   送り状番号 ${opts.carrier ?? "ヤマト運輸"}        [ ${t} ]`),
    "※配送状況の反映が21時頃となる場合があります。",
    "納品書・領収書は下記URLよりダウンロードできます。注文番号は本メールの上部に記載されております。",
  ].join("\n");
}

/** アプライドネット「商品出荷のご案内」（注文番号は追跡番号より後） */
export function appliedShippedMail(opts: { orderNo?: string; tracking?: string } = {}): string {
  return [
    "商品出荷のご案内：アプライドネット",
    "アプライド通信販売 <order@applied-net.example>",
    "見本様",
    "この度はアプライドネットをご利用いただき、誠に有難うございます。",
    "ご注文いただいておりました商品を出荷致します。",
    "出荷日：2026/11/26",
    "運送会社：ヤマト運輸",
    `送り状番号：${opts.tracking ?? "222233334444"}`,
    "[配送状況照会]",
    "ゆうパック：https://tracking.example/japanpost",
    "佐川急便：https://tracking.example/sagawa",
    "大変恐れ入りますが、運送会社は出荷倉庫によって異なります。",
    "----------------------------------------------------------",
    `【注文確定番号】1000001番 【自動返信注文番号】${opts.orderNo ?? "P100000000000000001"}`,
    "【お支払方法】 クレジットカード",
    "ご注文日:2026/11/24 11:42:00",
    `注文番号:${opts.orderNo ?? "P100000000000000001"}`,
    "■ご注文内容",
    "メーカーK PCケース ミニタワー Micro-ATX",
    "単価：6,450円 数量：2 金額：12,900円",
  ].join("\n");
}

/** ソフマップ・ドットコム「ご注文の商品を発送しました。」 */
export function sofmapShippedMail(opts: { orderNo?: string; tracking?: string } = {}): string {
  const no = opts.orderNo ?? "000000001";
  return [
    `ソフマップ・ドットコム (No.${no}) ご注文の商品を発送しました。`,
    "ソフマップ・ドットコム <support@cc.sofmap.example>",
    "■■■■■ ご注文の商品を発送しました■■■■■",
    "見本 太郎 様",
    "ご注文商品の発送手続きを行いましたのでお知らせいたします。",
    "＜ご注文番号＞",
    `  ${no}`,
    "＜商品名＞(新品)",
    "マザーボード メーカーA B850M ［MicroATX］",
    "＜数 量＞1個",
    "＜発送日＞11月24日",
    `配送会社：佐川急便 ${opts.tracking ?? "333344445555"}`,
    `https://tracking.example/sagawa?no=${opts.tracking ?? "333344445555"}`,
    "ご注文合計額 13,980円",
  ].join("\n");
}

/** コジマネット「ご注文商品の出荷準備が整いました」（お届け先の欄がある。テストで返さないことを確かめる） */
export function kojimaShippedMail(opts: { orderNo?: string; tracking?: string } = {}): string {
  return [
    "【コジマネット】ご注文商品の出荷準備が整いました",
    "コジマネット <ec-support@kojima.example>",
    "見本 太郎様",
    "ご注文いただいております「宅配便お届け商品」の出荷準備が整いましたのでご案内いたします。",
    "■ご注文内容",
    `[ご注文番号] ${opts.orderNo ?? "2026000000001"}`,
    "[ご注文日時] 2026/11/24 13:49:48",
    "商品 メーカーA マザーボード(Socket AM5) B850M",
    "数量 1",
    "■お届け先",
    "[お名前] 見本 太郎様",
    "[ご住所] 0000000",
    "    架空県 見本市 1-2-3",
    "[電話番号] 00000000000",
    "■配送状況のご確認",
    "[配送会社] 佐川急便（宅配）",
    `[追跡番号] ${opts.tracking ?? "444455556666"}`,
    "[配送状況] https://tracking.example/sagawa",
  ].join("\n");
}

/** Amazon.co.jp「配達済み: 「○○」N点」 */
export function amazonDeliveredMail(opts: { orderNo?: string } = {}): string {
  return [
    "配達済み: 「メーカーT ケースファン...」24点",
    "Amazon.co.jp <order-update@amazon.example>",
    "注文履歴 アカウントサービス 再購入",
    "荷物は配達済みです!",
    "本日お届け済み",
    "ご注文商品を住人の方に直接手渡しました。",
    "見本 - 架空県",
    `注文番号 ‫‫‬${opts.orderNo ?? "249-0000001-0000001"}`,
    "配送状況を確認",
    "©2026 Amazon.com. All rights reserved.",
  ].join("\n");
}

/** Amazon.co.jp「注文済み」で、1通に注文が2つ入っているもの（同じ注文番号がお届け日ごとに2回出てくる） */
export function amazonTwoOrdersMail(): string {
  const block = (no: string, name: string, qty: number, unit: number) => [
    "日曜日にお届け",
    "見本 - 架空県",
    `注文番号 ‫‫‬${no}`,
    "注文内容の表示と変更",
    name,
    `数量: ${qty}`,
    `￥${unit.toLocaleString()}`,
  ];
  return [
    "注文済み: 「メーカーA B850M...」3点とさらに48点の商品",
    "Amazon.co.jp <auto-confirm@amazon.example>  2026年11月27日 12:34",
    "ご注文ありがとうございます。",
    "注文済み 発送済み 配達中 配達済み",
    ...block("249-0000201-0000201", "メーカーT ケースファン 120mm ...", 12, 816),
    ...block("249-0000201-0000201", "メーカーA B850M マザーボード ...", 3, 13830),
    "合計                                ￥51,282",
    ...block("249-0000202-0000202", "メーカーT ケースファン 120mm 黒...", 24, 601),
    "合計                                ￥14,424",
    "セール商品のお買い物を続ける",
    "©2026 Amazon.com. All rights reserved.",
  ].join("\n");
}

/** Joshin web「商品出荷のご案内」（何個口かは伝票番号が「,」で並ぶ） */
export function joshinShippedMail(opts: { orderNo?: string; tracking?: string[] } = {}): string {
  const no = opts.orderNo ?? "66000001";
  const tracking = opts.tracking ?? ["555566667777", "555566668888"];
  return [
    `[Joshin web] 商品出荷のご案内 ( お問い合わせ番号 :${no})`,
    "Joshin web 事務局 <auto@joshin.example>",
    "日頃は、Joshin web をご利用いただきまして誠にありがとうございます。",
    "ご注文いただきました商品を、本日出荷いたしましたので",
    "宅配便伝票番号をご案内させていただきます。",
    ` ご注文番号【${no}】`,
    " 弊社センター出荷日：2026年11月22日",
    "----------------",
    "宅配会社：ヤマト運輸",
    `伝票番号：${tracking.join(",")}`,
    "「荷物お問い合わせシステム」",
    ` https://tracking.example/yamato?no01=${tracking[0]}`,
    " TEL:0000-00-0000",
    "----------------",
    "■ご注文内容のご確認",
    ` 【${no}】`,
    "株式会社Joshin Joshin web事務局",
  ].join("\n");
}

/** ソフマップ・ドットコム「お申込ありがとうございます。」（商品ごとの金額はない） */
export function sofmapOrderMail(opts: { orderNo?: string; items?: { name: string; qty: number }[]; total?: number; shipping?: number } = {}): string {
  const items = opts.items ?? [{ name: "マザーボード Ｂ８５０Ｍ－Ｘ ＷｉＦｉ…", qty: 1 }];
  return [
    `ソフマップ・ドットコム (No.${opts.orderNo ?? "000000001"}) お申込ありがとうございます。`,
    "ソフマップ・ドットコム <support@cc.sofmap.example>",
    "見本 太郎 様",
    "このたびはソフマップ・ドットコムをご利用いただき、誠にありがとうございます。",
    "＜お支払い方法＞ ＜お支払い回数＞",
    " クレジットカード 翌月１回払い",
    "＜ご注文番号＞",
    `  ${opts.orderNo ?? "000000001"}`,
    "＜商 品 名＞             ＜数量＞",
    ...items.map((i) => `・(新品) ${i.name} ${i.qty}個`),
    "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━",
    ...(opts.shipping ? [`   送料 ${opts.shipping.toLocaleString()}円`] : []),
    `   ご注文合計額 ${(opts.total ?? 13980).toLocaleString()}円`,
    `   お支払い総額 ${(opts.total ?? 13980).toLocaleString()}円`,
  ].join("\n");
}

/** アプライドネット「ご注文ありがとうございました。」（自動返信。お客様情報の欄がある。テストで返さないことを確かめる） */
export function appliedOrderMail(opts: { orderNo?: string; shipping?: number } = {}): string {
  const ship = opts.shipping ?? 0;
  return [
    "【アプライドネット】ご注文ありがとうございました。",
    "アプライドネット <order@applied-net.example>",
    "見本(ミホン)様",
    "■注意□ こちらは自動返信メールです。注文確定メールではございません。",
    "【注文情報】",
    "ご注文日:2026-11-24 (11:42:42)",
    `注文番号:${opts.orderNo ?? "P100000000000000001"}`,
    "----------------------------------------------------------------------",
    "お客様情報",
    "■注文者 見本 ミホン",
    "■ご住所 〒999-9999 架空県見本市1-2-3",
    "[TEL]:099-9999-9999",
    "----------------------------------------------------------------------",
    "■ご注文内容",
    "※ 商品名 : メーカーK PCケース ミニタワー ピラーレス ARGBファン2個標準搭載 ガラスパ",
    "ネル Micro-ATX 【キャンセル不可】 (2～5営業日で出荷予定)",
    "※ 商品コード : 0000-0000000000001-ds",
    "※ 小計 : 6,450円 X 2個 = 12,900円 (税込)",
    "※ 商品名 : メーカーF ケースファン 120mm",
    "※ 商品コード : 0000-0000000000002-ds",
    "※ 小計 : 980円 X 3個 = 2,940円 (税込)",
    "※ 配送方法 : ヤマト運輸・ゆうパック 他",
    `※ 送料 : ${ship.toLocaleString()}円`,
    "-----------------------------------------------------------",
    `商品合計(税込) : 15,840円`,
    `注文合計額 : ${(15840 + ship).toLocaleString()}円`,
    "■決済情報",
    "クレジットカード",
  ].join("\n");
}

/** 自社の商品を Amazon（FBA）がお客様へ発送した知らせ（出品者に届く） */
export function amazonFbaSaleMail(opts: { orderNo?: string; tracking?: string } = {}): string {
  return [
    `注文番号： ${opts.orderNo ?? "503-0000000-0000001"}`,
    "数量 注文商品 発送元：",
    "1 見本ポーチ 2層式 Amazon",
    `配送の追跡： ${opts.tracking ?? "DA0000000001"}`,
    "以下の完了した注文商品は、",
    "Amazon.co.jp",
    "によって次の発送先に発送されました。",
    "見本 太郎 架空県架空市1-1",
  ].join("\n");
}
