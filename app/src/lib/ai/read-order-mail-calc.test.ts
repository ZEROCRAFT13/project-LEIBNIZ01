// 読めなかったショップのメールの読み取り（ローカルLLMの答えの確かめ方）。入力は作ったダミー
import { describe, expect, it } from "vitest";
import { AI_DRAFT_NOTE, looksLikePersonalInfo, parseOrderMailReading } from "@/lib/ai/read-order-mail-calc";

const TODAY = "2026-12-10";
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
    const r = parseOrderMailReading(good, "ソフマップ", "2026-12-02", TODAY);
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

  it("合計が合わなければ、ほかの読み方と同じように気になる点に出す（モデルに計算させない）", () => {
    const r = parseOrderMailReading({ ...good, total: 31000 }, "ソフマップ", null, TODAY);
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
    );
    if (r?.mailType !== "order") throw new Error("order");
    expect(r.order).toMatchObject({ parser: "joshin", supplierName: "Joshin", orderNo: null, orderedOn: "2026-12-02", paymentMethod: null, total: null, tax: null });
    expect(r.order.issues).toContain("注文番号が読み取れませんでした。");
    expect(r.order.issues).toContain("注文日はメールを受け取った日（2026-12-02）にしました。ちがっていたら直してください。");
  });

  it("発送・そのほかのメールならそう返す。答えの形がちがう・知らないショップなら null", () => {
    expect(parseOrderMailReading({ mail_type: "shipping" }, "ドスパラ", null, TODAY)).toEqual({ mailType: "shipping" });
    expect(parseOrderMailReading({ mail_type: "other" }, "ドスパラ", null, TODAY)).toEqual({ mailType: "other" });
    expect(parseOrderMailReading({ mail_type: "order", lines: "x" }, "ドスパラ", null, TODAY)).toBeNull();
    expect(parseOrderMailReading("text", "ドスパラ", null, TODAY)).toBeNull();
    expect(parseOrderMailReading(good, "どこかの店", null, TODAY)).toBeNull();
  });

  it("宛名・住所・電話・メールらしいもの", () => {
    expect(looksLikePersonalInfo("テスト 花子様")).toBe(true);
    expect(looksLikePersonalInfo("03-0000-0000")).toBe(true);
    expect(looksLikePersonalInfo("test@example.jp")).toBe(true);
    expect(looksLikePersonalInfo("大阪府テスト市")).toBe(true);
    expect(looksLikePersonalInfo("法人仕様 ケース ATX")).toBe(false);
    expect(looksLikePersonalInfo("DDR5-5600 16GB×2")).toBe(false);
  });
});
