// 読めなかったショップのメールの読み取り（ローカルLLMの答えの確かめ方）。入力は作ったダミー
import { describe, expect, it } from "vitest";
import { AI_DRAFT_NOTE, appearsInMail, looksLikePersonalInfo, parseOrderMailReading } from "@/lib/ai/read-order-mail-calc";

const TODAY = "2026-12-10";
/** 作ったダミーのメール本文（番号が本当に書いてあるかを確かめるため） */
const MAIL = "ご注文番号：AB-0000-1111\n発送しました ヤマト運輸 お問い合わせ番号 1234-5678-9012\n注文番号 98765432 佐川急便 3333 4444 5555";
const good = {
  mail_type: "order",
  order_no: "ab-0000-1111",
  ordered_on: "2026/12/1",
  payment: "card",
  total: 30800,
  tax: 2800,
  lines: [
    { description: "テスト用 SSD 1TB　M.2 2280", qty: 2, unit_price: 14800, line_total: 29600, kind: "item" },
    { description: "送料", qty: 1, unit_price: 1200, line_total: 1200, kind: "fee" },
  ],
};

describe("ローカルLLMが読んだ注文確認メール", () => {
  it("ショップ（読み方・仕入先）はプログラムが決め、値は形をそろえて下書きの形にする。検算が合えば気になる点は AI の注意だけ", () => {
    const full = parseOrderMailReading(good, "ソフマップ", "2026-12-02", TODAY, MAIL);
    expect(full && "orders" in full ? full.orders : null).toHaveLength(1);
    const r = full && "orders" in full ? { ...full, orders: undefined } : full;
    expect(r).toEqual({
      mailType: "order",
      dropped: 0,
      order: {
        parser: "sofmap",
        supplierName: "ソフマップ",
        orderNo: "AB-0000-1111",
        orderedOn: "2026-12-01",
        paymentMethod: "card",
        total: 30800,
        tax: 2800,
        lines: [
          { description: "テスト用 SSD 1TB M.2 2280", qty: 2, unitPrice: 14800, lineTotal: 29600, kind: "item" },
          { description: "送料", qty: 1, unitPrice: 1200, lineTotal: 1200, kind: "fee" },
        ],
        issues: [AI_DRAFT_NOTE],
      },
    });
  });

  it("AI の答えに注文番号がなくても（伏せ字で読めない）、本文に1つだけ書いてあればそれを使う。2つ以上なら決めない", () => {
    const read = (text: string) => {
      const r = parseOrderMailReading({ ...good, order_no: "［番号］" }, "コジマネット", null, TODAY, text);
      if (r?.mailType !== "order") throw new Error("order");
      return r.order;
    };
    const one = read("[ご注文番号] 2026000003005\n合計 30,800円\nご注文番号：2026000003005".normalize("NFKC"));
    expect(one).toMatchObject({ orderNo: "2026000003005", issues: [AI_DRAFT_NOTE] });
    expect(read("注文番号 249-0000001-0000001\n注文番号 249-0000002-0000002").orderNo).toBeNull();
  });

  it("合計が合わなければ、ほかの読み方と同じように気になる点に出す（モデルに計算させない）", () => {
    const r = parseOrderMailReading({ ...good, total: 31000 }, "ソフマップ", null, TODAY, MAIL);
    if (r?.mailType !== "order") throw new Error("order");
    expect(r.order.issues.some((i) => i.includes("合いません"))).toBe(true);
  });

  it("形がおかしい行（数量0・金額が文字・宛名や住所らしいもの）は入れず、何行落としたかを出す", () => {
    const r = parseOrderMailReading(
      {
        ...good,
        lines: [
          ...good.lines,
          { description: "部品", qty: 0, unit_price: 100, line_total: 0, kind: "item" },
          { description: "部品", qty: 1, unit_price: null, line_total: "100", kind: "item" },
          { description: "テスト 太郎 様", qty: 1, unit_price: null, line_total: 0, kind: "item" },
          { description: "〒100-0000 東京都千代田区", qty: 1, unit_price: null, line_total: 0, kind: "fee" },
        ],
      },
      "ソフマップ",
      null,
      TODAY,
      MAIL,
    );
    if (r?.mailType !== "order") throw new Error("order");
    expect(r.dropped).toBe(4);
    expect(r.order.lines).toHaveLength(2);
    expect(r.order.issues).toContain("読み取った明細のうち 4行は、形がおかしいので入れていません。メールと見比べてください。");
  });

  it("注文番号・日付・支払い・合計の形がおかしければ空にする。注文日がなければ受け取った日にする", () => {
    const r = parseOrderMailReading(
      { ...good, order_no: "注文番号は12345", ordered_on: "2099-01-01", payment: "points", total: -5, tax: "280" },
      "Joshin web",
      "2026-12-02",
      TODAY,
      MAIL,
    );
    if (r?.mailType !== "order") throw new Error("order");
    expect(r.order).toMatchObject({ parser: "joshin", supplierName: "Joshin", orderNo: null, orderedOn: "2026-12-02", paymentMethod: null, total: null, tax: null });
    expect(r.order.issues).toContain("注文番号が読み取れませんでした。");
    expect(r.order.issues).toContain("注文日はメールを受け取った日（2026-12-02）にしました。ちがっていたら直してください。");
  });

  it("注文番号がメールに書いていなければ入れない（モデルが作った番号を使わない）", () => {
    const r = parseOrderMailReading({ ...good, order_no: "ZZ-9999-9999" }, "ソフマップ", null, TODAY, MAIL);
    if (r?.mailType !== "order") throw new Error("order");
    expect(r.order.orderNo).toBeNull();
    expect(r.order.issues).toContain("読み取った注文番号（ZZ-9999-9999）がメールに見つからないので、入れていません。");
  });

  it("発送のメール：注文番号と追跡番号がメールに書いてあるものだけを知らせにする", () => {
    const r = parseOrderMailReading(
      {
        mail_type: "shipping",
        shipments: [
          { order_no: "ab-0000-1111", carrier: "yamato", tracking_no: "123456789012" },
          { order_no: "98765432", carrier: "sagawa", tracking_no: "3333-4444-5555" },
          { order_no: "98765432", carrier: "sagawa", tracking_no: "999999999999" }, // 書いていない追跡番号
          { order_no: "11112222", carrier: "yamato", tracking_no: "123456789012" }, // 書いていない注文番号
          { order_no: "98765432", carrier: "ufo", tracking_no: "333344445555" }, // 知らない運送会社
        ],
      },
      "ソフマップ",
      null,
      TODAY,
      MAIL,
    );
    expect(r).toEqual({
      mailType: "shipping",
      dropped: 3,
      events: [
        { orderNo: "AB-0000-1111", event: "shipped", carrier: "yamato", trackingNo: "123456789012" },
        { orderNo: "98765432", event: "shipped", carrier: "sagawa", trackingNo: "333344445555" },
      ],
    });
  });

  it("配達済みのメール：書いてある注文番号だけ", () => {
    expect(parseOrderMailReading({ mail_type: "delivered", order_no: "98765432" }, "Amazon.co.jp", null, TODAY, MAIL)).toEqual({
      mailType: "delivered",
      dropped: 0,
      events: [{ orderNo: "98765432", event: "delivered", carrier: null, trackingNo: null }],
    });
    expect(parseOrderMailReading({ mail_type: "delivered", order_no: "55556666" }, "Amazon.co.jp", null, TODAY, MAIL)).toEqual({
      mailType: "delivered",
      dropped: 1,
      events: [],
    });
  });

  it("短すぎる番号は、たまたま合うので認めない", () => {
    expect(appearsInMail(MAIL, "0000")).toBe(false);
    expect(appearsInMail(MAIL, "AB00001111")).toBe(true);
  });

  it("そのほかのメールならそう返す。答えの形がちがえば null。決まったショップでなければ、送り主のショップとして読む", () => {
    expect(parseOrderMailReading({ mail_type: "other" }, "ドスパラ", null, TODAY, MAIL)).toEqual({ mailType: "other" });
    expect(parseOrderMailReading({ mail_type: "returned" }, "ドスパラ", null, TODAY, MAIL)).toBeNull();
    expect(parseOrderMailReading({ mail_type: "order", lines: "x" }, "ドスパラ", null, TODAY, MAIL)).toBeNull();
    expect(parseOrderMailReading("text", "ドスパラ", null, TODAY, MAIL)).toBeNull();
    const unknown = parseOrderMailReading(good, "?shop.example.jp", null, TODAY, MAIL);
    expect(unknown).toMatchObject({ mailType: "order", order: { parser: "ai", supplierName: "shop.example.jp" } });
  });

  it("宛名・住所・電話・メールらしいもの", () => {
    expect(looksLikePersonalInfo("テスト 花子様")).toBe(true);
    expect(looksLikePersonalInfo("03-0000-0000")).toBe(true);
    expect(looksLikePersonalInfo("test@example.jp")).toBe(true);
    expect(looksLikePersonalInfo("大阪府テスト市")).toBe(true);
    expect(looksLikePersonalInfo("法人仕様 ケース ATX")).toBe(false);
    expect(looksLikePersonalInfo("DDR5-5600 16GB×2")).toBe(false);
  });

  it("1通に注文が2つ以上：2つ目からは other_orders を同じ確かめ方で読み、注文ごとに分ける（同じ注文番号は1つに）", () => {
    const second = { order_no: null, ordered_on: "2026-12-01", payment: "card", total: 1200, tax: null, lines: [{ description: "送料", qty: 1, unit_price: 1200, line_total: 1200, kind: "fee" }] };
    const r = parseOrderMailReading({ ...good, other_orders: [second, { ...second, order_no: good.order_no }] }, "ソフマップ", null, TODAY, MAIL);
    expect(r && "orders" in r ? r.orders.length : 0).toBe(2);
  });
});
