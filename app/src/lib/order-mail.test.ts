// 注文確認メールの読み取り（金額の検算もふくむ。お金の計算なのでテストする: ルール10）
import { describe, expect, it } from "vitest";
import { amazonMail, amazonTwoOrdersMail, appliedOrderMail, dosparaMail, joshinMail, sofmapOrderMail } from "@/test/mail-fixtures";
import { itemKey, parseOrderMail, parseOrderMails, splitLineTotal } from "./order-mail";

describe("ドスパラの「ご注文確定のお知らせ」", () => {
  it("「ご注文を承りました」の【ご注文日】も注文日として読む。税込金額が読めなければ「お支払金額」を使う", () => {
    const text = dosparaMail({ total: 88900 }).replace("【受注日】", "【ご注文日】").replace(/税込金額[^\n]*/, "お支払金額：88,900円");
    expect(parseOrderMail(text)).toMatchObject({ orderedOn: "2026-10-30", total: 88900 });
  });

  it("注文番号・注文日・支払い方法・明細・合計を読み取る", () => {
    const r = parseOrderMail(dosparaMail({}));
    expect(r).toEqual({
      parser: "dospara",
      supplierName: "ドスパラ",
      orderNo: "EC0000000001",
      orderedOn: "2026-10-30",
      paymentMethod: "card",
      total: 88900,
      tax: null,
      lines: [
        { description: "メーカーC B850 ATX (B850 AM5 ATX)", unitPrice: 24980, qty: 2, lineTotal: 49960, kind: "item" },
        { description: "メーカーS NV4-1TB (NVMe Gen4 1TB)", unitPrice: 12980, qty: 3, lineTotal: 38940, kind: "item" },
      ],
      issues: [],
    });
  });

  it("宛名や住所は読み取った項目に入らない", () => {
    const r = JSON.stringify(parseOrderMail(dosparaMail({})));
    expect(r).not.toContain("見本 太郎");
    expect(r).not.toContain("大阪府");
  });

  it("送料があれば「部品以外」の行にする", () => {
    const r = parseOrderMail(dosparaMail({ shipping: 880 }));
    expect(r?.lines.at(-1)).toEqual({ description: "送料", qty: 1, unitPrice: 880, lineTotal: 880, kind: "fee" });
    expect(r?.total).toBe(89780);
    expect(r?.issues).toEqual([]);
  });

  it("明細の合計がメールの合計と合わなければ、気になる点に出す（値引き・ポイントなど）", () => {
    const r = parseOrderMail(dosparaMail({ total: 87900 }));
    expect(r?.issues).toEqual([
      "明細の合計（88,900円）がメールの合計（87,900円）と合いません。値引きやポイントの行がないか確かめてください。",
    ]);
  });

  it("単価と数量が同じ行に書いてあっても読める。日付の桁が1つでも読める", () => {
    const text = dosparaMail({ date: "2026/1/5" }).replace("(B850 AM5 ATX)\r\n単価", "(B850 AM5 ATX) 単価");
    const r = parseOrderMail(text);
    expect(r?.orderedOn).toBe("2026-01-05");
    expect(r?.lines[0]).toMatchObject({ description: "メーカーC B850 ATX (B850 AM5 ATX)", qty: 2, lineTotal: 49960 });
  });

  it("振込・代引きの支払いも見分ける", () => {
    expect(parseOrderMail(dosparaMail({ payment: "銀行振込" }))?.paymentMethod).toBe("bank");
    expect(parseOrderMail(dosparaMail({ payment: "代金引換" }))?.paymentMethod).toBe("cod");
  });

  it("全角の数字やコロンでも読める", () => {
    const r = parseOrderMail(dosparaMail({}).replace("EC0000000001", "ＥＣ０００００００００１"));
    expect(r?.orderNo).toBe("EC0000000001");
  });

  it("明細が読めなければ、そのことを気になる点に出す", () => {
    const r = parseOrderMail("ドスパラ\n【ご注文番号】 EC0000000002\n【受注日】 2026/10/30\n税込金額： 1,000円");
    expect(r?.issues).toContain("商品の明細が読み取れませんでした。");
  });

  it("ほかのショップのメールは読まない", () => {
    expect(parseOrderMail("ヨドバシ ご注文の確認 注文番号 0000000000")).toBeNull();
    expect(parseOrderMail("")).toBeNull();
  });
});

describe("商品名をそろえる（型番の対応を覚える鍵）", () => {
  it("全角・大文字小文字・空白のちがいを気にしない", () => {
    expect(itemKey("ＡＳＲｏｃｋ  H610M-HVS")).toBe(itemKey("asrock h610m-hvs"));
  });
});

describe("金額を数量で割り切れないとき", () => {
  it.each([
    [33657, 5, [{ qty: 3, unitPrice: 6731 }, { qty: 2, unitPrice: 6732 }]],
    [11599, 6, [{ qty: 5, unitPrice: 1933 }, { qty: 1, unitPrice: 1934 }]],
    [224400, 30, [{ qty: 30, unitPrice: 7480 }]],
    [0, 2, [{ qty: 2, unitPrice: 0 }]],
  ])("%i円 ÷ %i個 → %o", (total, qty, expected) => {
    const parts = splitLineTotal(total, qty);
    expect(parts).toEqual(expected);
    expect(parts.reduce((s, p) => s + p.qty * p.unitPrice, 0)).toBe(total);
    expect(parts.reduce((s, p) => s + p.qty, 0)).toBe(qty);
  });

  it("どの組み合わせでも、合計と個数がぴったり合う", () => {
    for (let total = 0; total < 400; total += 7) {
      for (let qty = 1; qty <= 12; qty++) {
        const parts = splitLineTotal(total, qty);
        expect(parts.reduce((s, p) => s + p.qty * p.unitPrice, 0)).toBe(total);
        expect(parts.reduce((s, p) => s + p.qty, 0)).toBe(qty);
      }
    }
  });

  it("おかしな値は断る", () => {
    expect(() => splitLineTotal(100, 0)).toThrow();
    expect(() => splitLineTotal(-1, 1)).toThrow();
    expect(() => splitLineTotal(1.5, 1)).toThrow();
  });
});

describe("Joshin web の「ご注文承りました」", () => {
  it("注文番号・注文日・支払い方法・明細（型番つき）・合計・うち消費税を読み取る", () => {
    const r = parseOrderMail(joshinMail({}));
    expect(r).toEqual({
      parser: "joshin",
      supplierName: "Joshin",
      orderNo: "66000001",
      orderedOn: "2026-01-18",
      paymentMethod: "card",
      total: 49960,
      tax: 4542,
      lines: [
        {
          description: "メーカーC B850 ATX マザーボード【国内正規品】（型番 B850-ATX）",
          qty: 2,
          unitPrice: 24980,
          lineTotal: 49960,
          kind: "item",
          key: "joshin:4500000000001",
        },
      ],
      issues: [],
    });
  });

  it("商品が複数・送料ありでも合計が合う", () => {
    const r = parseOrderMail(
      joshinMail({
        items: [
          { no: "4500000000001", name: "マザーボード A", model: "MB-A", unit: 24980, qty: 2 },
          { no: "4500000000002", name: "SSD B", model: "SSD-B", unit: 12980, qty: 1 },
        ],
        shipping: 550,
      }),
    );
    expect(r?.lines.map((l) => [l.kind, l.qty, l.lineTotal, l.key])).toEqual([
      ["item", 2, 49960, "joshin:4500000000001"],
      ["item", 1, 12980, "joshin:4500000000002"],
      ["fee", 1, 550, undefined],
    ]);
    expect(r?.total).toBe(63490);
    expect(r?.issues).toEqual([]);
  });

  it("ポイント・クーポンを使っていたら、気になる点に出す", () => {
    expect(parseOrderMail(joshinMail({ points: 1000 }))?.issues).toEqual([
      "ポイント・クーポンを 1,000円 使っています。仕入れの金額の扱いを確かめてください。",
    ]);
  });

  it("宛名は読み取った項目に入らない", () => {
    expect(JSON.stringify(parseOrderMail(joshinMail({})))).not.toContain("見本");
  });
});

describe("Amazon.co.jp の「注文済み」", () => {
  it("注文番号・数量・単価・合計を読み取る（金額は1個あたりの単価）。見えない向きの文字は取る", () => {
    const r = parseOrderMail(amazonMail({}));
    expect(r).toMatchObject({
      parser: "amazon",
      supplierName: "Amazon",
      orderNo: "249-0000001-0000001",
      orderedOn: "2026-02-23",
      paymentMethod: null,
      total: 82900,
      tax: null,
      lines: [
        { description: "メーカーM DDR5-5600 32GB デスクトップPC用 メモ...", qty: 2, unitPrice: 21980, lineTotal: 43960, kind: "item" },
        { description: "メーカーS NVMe SSD 1TB Gen4 Internal SSD -...", qty: 3, unitPrice: 12980, lineTotal: 38940, kind: "item" },
      ],
    });
  });

  it("商品名が途中で切れていることと、注文日をメールの日付から入れたことを知らせる", () => {
    expect(parseOrderMail(amazonMail({}))?.issues).toEqual([
      "Amazon のメールは商品名が途中までしか書かれていません。容量ちがいなど似た商品を取りちがえないよう、型番をよく確かめてください。",
      "注文日はメールの日付から入れました。ちがっていたら直してください。",
    ]);
  });

  it("本文だけを貼った（日付がない）ときは、注文日が読めないと知らせる", () => {
    const r = parseOrderMail(amazonMail({ date: false }));
    expect(r?.orderedOn).toBeNull();
    expect(r?.issues).toContain("注文日が読み取れませんでした。");
  });

  it("おすすめ商品の値段（セール商品）は明細に入れない。宛名も入れない", () => {
    const r = parseOrderMail(amazonMail({}));
    expect(r?.lines).toHaveLength(2);
    expect(JSON.stringify(r)).not.toContain("見本");
  });

  it("1通に注文が2つあれば、注文ごとに分ける（同じ注文番号のところはまとめ、合計も注文ごと）", () => {
    const r = parseOrderMails(amazonTwoOrdersMail());
    expect(r.map((o) => ({ no: o.orderNo, total: o.total, qty: o.lines.map((l) => l.qty) }))).toEqual([
      { no: "249-0000201-0000201", total: 51282, qty: [12, 3] },
      { no: "249-0000202-0000202", total: 14424, qty: [24] },
    ]);
    for (const o of r) {
      expect(o.orderedOn).toBe("2026-11-27");
      expect(o.issues).toContain("このメールには注文が2つ入っていたので、注文ごとに下書きを分けました。");
      expect(o.issues.filter((i) => i.includes("合いません"))).toEqual([]);
    }
  });
});

describe("印刷やコピーで行が崩れたメール", () => {
  it("ドスパラ：税込金額の数字が前の行にずれていても読む", () => {
    const text = dosparaMail({}).replace("-------------------------------------------\r\n税込金額：       88,900円", "-----------返信88,900円 転送\r\n税込金額：");
    expect(parseOrderMail(text)).toMatchObject({ total: 88900, issues: [] });
  });

  it("Amazon：商品名の続きが「数量」の下にずれていても読む", () => {
    const text = amazonMail({}).replace("メーカーM DDR5-5600 32GB デスクトップPC用 メモ...\n数量: 2", "メーカーM DDR5-5600 32GB\n数量: 2\nデスクトップPC用 メモ...");
    expect(parseOrderMail(text)?.lines[0]).toMatchObject({
      description: "メーカーM DDR5-5600 32GB デスクトップPC用 メモ...",
      qty: 2,
      unitPrice: 21980,
    });
  });

  it("Joshin：合計の行が崩れていたら「今回お支払い予定金額」から合計を出す", () => {
    const text = joshinMail({}).replace("   合計 ￥  : 49,960", "合計 ￥") + "\n今回お支払い\n予定金額:￥49,960\nうち消費税:(￥4,542)";
    expect(parseOrderMail(text)).toMatchObject({ total: 49960, issues: [] });
  });
});

describe("ソフマップ・ドットコムの「お申込ありがとうございます」", () => {
  it("商品が1つなら、合計（送料を除く）をその商品の金額にする。全角の商品名もそろえる", () => {
    const r = parseOrderMail(sofmapOrderMail({ orderNo: "000000123", total: 14860, shipping: 880 }));
    expect(r).toMatchObject({ parser: "sofmap", supplierName: "ソフマップ", orderNo: "000000123", orderedOn: null, paymentMethod: "card", total: 14860 });
    expect(r?.lines).toEqual([
      { description: "マザーボード B850M-X WiFi...", qty: 1, unitPrice: null, lineTotal: 13980, kind: "item" },
      { description: "送料", qty: 1, unitPrice: 880, lineTotal: 880, kind: "fee" },
    ]);
    expect(r?.issues).toEqual(["商品名が途中までしか書かれていません。型番をよく確かめてください。", "注文日が読み取れませんでした。"]);
  });

  it("商品が2つ以上なら金額を分けられないので、手で登録するよう知らせる", () => {
    const r = parseOrderMail(sofmapOrderMail({ items: [{ name: "メモリ 16GB", qty: 2 }, { name: "SSD 1TB", qty: 1 }], total: 30000 }));
    expect(r?.lines.map((l) => [l.description, l.qty, l.lineTotal])).toEqual([
      ["メモリ 16GB", 2, 0],
      ["SSD 1TB", 1, 0],
    ]);
    expect(r?.issues[0]).toContain("商品ごとの金額が書いてありません");
  });
});

describe("アプライドネットの「ご注文ありがとうございました」", () => {
  it("商品名（次の行に続いても）・商品コード・単価×数量・送料・合計を読む。お客様情報は返さない", () => {
    const r = parseOrderMail(appliedOrderMail({ orderNo: "P100000000000000123", shipping: 990 }));
    expect(r).toMatchObject({
      parser: "applied",
      supplierName: "アプライドネット",
      orderNo: "P100000000000000123",
      orderedOn: "2026-11-24",
      paymentMethod: "card",
      total: 16830,
    });
    expect(r?.lines).toEqual([
      {
        description: "メーカーK PCケース ミニタワー ピラーレス ARGBファン2個標準搭載 ガラスパ ネル Micro-ATX 【キャンセル不可】 (2~5営業日で出荷予定)",
        qty: 2,
        unitPrice: 6450,
        lineTotal: 12900,
        kind: "item",
        key: "applied:0000-0000000000001-ds",
      },
      { description: "メーカーF ケースファン 120mm", qty: 3, unitPrice: 980, lineTotal: 2940, kind: "item", key: "applied:0000-0000000000002-ds" },
      { description: "送料", qty: 1, unitPrice: 990, lineTotal: 990, kind: "fee" },
    ]);
    expect(r?.issues).toEqual([expect.stringContaining("自動返信")]);
    const json = JSON.stringify(r);
    for (const pii of ["見本", "ミホン", "架空県", "999-9999"]) expect(json).not.toContain(pii);
  });
});

