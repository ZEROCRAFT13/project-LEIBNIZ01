// 発送・配達のメールの読み取り（DBを使わない。メールはダミー）
import { describe, expect, it } from "vitest";
import { parseOrderMail } from "@/lib/order-mail";
import { carrierFrom, parseShippingMail } from "@/lib/shipping-mail";
import {
  amazonDeliveredMail,
  amazonMail,
  appliedShippedMail,
  dosparaMail,
  dosparaShippedMail,
  joshinMail,
  joshinShippedMail,
  kojimaShippedMail,
  sofmapShippedMail,
} from "@/test/mail-fixtures";

describe("発送・配達のメール", () => {
  it("ドスパラ：注文番号と、送り状番号（運送会社つき）を読む。2個口なら2つ", () => {
    expect(parseShippingMail(dosparaShippedMail({ orderNo: "EC0000001234", tracking: ["1111-2222-3333", "111122224444"] }))).toEqual({
      parser: "dospara",
      supplierName: "ドスパラ",
      events: [
        { orderNo: "EC0000001234", event: "shipped", carrier: "yamato", trackingNo: "111122223333" },
        { orderNo: "EC0000001234", event: "shipped", carrier: "yamato", trackingNo: "111122224444" },
      ],
      issues: [],
    });
    expect(parseShippingMail(dosparaShippedMail({ carrier: "佐川急便" }))?.events[0].carrier).toBe("sagawa");
  });

  it("Joshin：ご注文番号【】と、「,」で並んだ伝票番号を読む（電話番号の行は読まない）", () => {
    expect(parseShippingMail(joshinShippedMail({ orderNo: "66000777", tracking: ["555566667777", "555566668888"] }))).toEqual({
      parser: "joshin",
      supplierName: "Joshin",
      events: [
        { orderNo: "66000777", event: "shipped", carrier: "yamato", trackingNo: "555566667777" },
        { orderNo: "66000777", event: "shipped", carrier: "yamato", trackingNo: "555566668888" },
      ],
      issues: [],
    });
  });

  it("アプライドネット：注文番号が追跡番号より後に書いてあっても読む。ほかの運送会社の案内の行には惑わされない", () => {
    expect(parseShippingMail(appliedShippedMail({ orderNo: "P100000000000000009", tracking: "222233339999" }))).toEqual({
      parser: "applied",
      supplierName: "アプライドネット",
      events: [{ orderNo: "P100000000000000009", event: "shipped", carrier: "yamato", trackingNo: "222233339999" }],
      issues: [],
    });
  });

  it("ソフマップ：＜ご注文番号＞と「配送会社：佐川急便 番号」を読む", () => {
    expect(parseShippingMail(sofmapShippedMail({ orderNo: "000000777", tracking: "333344447777" }))?.events).toEqual([
      { orderNo: "000000777", event: "shipped", carrier: "sagawa", trackingNo: "333344447777" },
    ]);
  });

  it("コジマ：[配送会社] と [追跡番号] を読む。宛名・住所・電話番号は返さない", () => {
    const r = parseShippingMail(kojimaShippedMail({ orderNo: "2026000000777", tracking: "444455557777" }));
    expect(r?.events).toEqual([{ orderNo: "2026000000777", event: "shipped", carrier: "sagawa", trackingNo: "444455557777" }]);
    const json = JSON.stringify(r);
    for (const pii of ["見本", "架空県", "00000000000", "0000000"]) expect(json).not.toContain(pii);
  });

  it("Amazon の配達済み：注文番号を読む（見えない向きの文字があっても）", () => {
    expect(parseShippingMail(amazonDeliveredMail({ orderNo: "249-0000007-0000007" }))).toEqual({
      parser: "amazon",
      supplierName: "Amazon",
      events: [{ orderNo: "249-0000007-0000007", event: "delivered", carrier: null, trackingNo: null }],
      issues: [],
    });
  });

  it("注文確認メールは発送のメールとして読まない（Amazon の「注文済み 発送済み 配達中 配達済み」の表示があっても）", () => {
    expect(parseShippingMail(amazonMail({}))).toBeNull();
    expect(parseShippingMail(dosparaMail({}))).toBeNull();
    expect(parseShippingMail(joshinMail({}))).toBeNull();
    expect(parseShippingMail("メールマガジン 今週のおすすめ ヤマト運輸で発送")).toBeNull();
  });

  it("発送のメールは注文確認メールとしても読まない（下書きにならない）", () => {
    expect(parseOrderMail(dosparaShippedMail({}))).toBeNull();
    expect(parseOrderMail(sofmapShippedMail({}))).toBeNull();
    expect(parseOrderMail(kojimaShippedMail({}))).toBeNull();
    expect(parseOrderMail(joshinShippedMail({}))).toBeNull();
    expect(parseOrderMail(appliedShippedMail({}))).toBeNull();
  });

  it("追跡番号が読めなければ、気になる点に残す", () => {
    const r = parseShippingMail(dosparaShippedMail({ tracking: ["12-34"] }));
    expect(r?.events).toEqual([]);
    expect(r?.issues).toEqual(["注文 EC0000000001 の追跡番号が読み取れませんでした。"]);
  });

  it("運送会社の名前を記号にする", () => {
    expect(["ヤマト運輸", "佐川急便（宅配）", "日本郵便", "ゆうパケット", "西濃運輸", "福山通運"].map(carrierFrom)).toEqual([
      "yamato",
      "sagawa",
      "japanpost",
      "japanpost",
      "seino",
      "other",
    ]);
  });
});
