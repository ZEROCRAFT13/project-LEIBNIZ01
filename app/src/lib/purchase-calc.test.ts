// 仕入れの金額の計算と入力の確かめ（お金の計算なので必ずテストする: CLAUDE.md ルール10）
import { describe, expect, it } from "vitest";
import {
  allocate,
  allocateExtras,
  draftTotals,
  isTrackingNo,
  lineExclTax,
  normalizeBoxLocation,
  normalizeTracking,
  paidAtOrder,
  parseCloseQty,
  parsePaidOn,
  parsePurchaseInput,
  perUnitAlloc,
  purchaseTotals,
  splitTax10,
} from "./purchase-calc";

describe("税込価格を税抜と消費税に分ける（10%）", () => {
  it.each([
    [98780, 89800, 8980],
    [52800, 48000, 4800],
    [110, 100, 10],
    [100, 91, 9], // 90.909… → 91
    [105, 95, 10], // 95.45… → 95
    [1, 1, 0],
    [0, 0, 0],
  ])("%i円 → 税抜 %i円 ＋ 税 %i円", (price, excl, tax) => {
    expect(splitTax10(price)).toEqual({ excl, tax });
    expect(excl + tax).toBe(price);
  });

  it("どの金額でも、税抜と税を足すと元の価格になる", () => {
    for (let p = 0; p < 5000; p++) {
      const { excl, tax } = splitTax10(p);
      expect(excl + tax).toBe(p);
      expect(tax).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("仕入れの合計", () => {
  it("数量×単価を足し、消費税は合計から1回だけ計算する（明細ごとの端数を積み上げない）", () => {
    const lines = [
      { qty: 2, unitPrice: 98780 },
      { qty: 1, unitPrice: 52800 },
      { qty: 1, unitPrice: 105 },
    ];
    expect(purchaseTotals(lines)).toEqual({ total: 250465, tax: 22770 });
    // 明細ごとに計算して足すと 8980×2 + 4800 + 10 = 22770（この例では同じ）。合計から1回で出す
    expect(purchaseTotals([{ qty: 3, unitPrice: 105 }])).toEqual({ total: 315, tax: 29 });
  });

  it("明細がなければ0円", () => {
    expect(purchaseTotals([])).toEqual({ total: 0, tax: 0 });
  });
});

describe("仕入れの入力を確かめる", () => {
  const today = "2026-11-01";
  const good = {
    supplierId: "2",
    orderNo: " ds-88120 ",
    orderedOn: "2026-10-30",
    paymentMethod: "card",
    tax: "",
    lines: [
      { partModelId: "3", description: "", qty: "2", unitPrice: "98,780" },
      { partModelId: null, description: "送料", qty: "1", unitPrice: "５５０" },
    ],
  };

  it("正しい入力は、合計を明細から計算し直し、消費税が空なら自動で入れる", () => {
    const r = parsePurchaseInput(good, today);
    expect(r).toEqual({
      ok: true,
      value: {
        supplierId: 2,
        orderNo: "ds-88120",
        orderedOn: "2026-10-30",
        paymentMethod: "card",
        lines: [
          { partModelId: 3, description: "", qty: 2, unitPrice: 98780 },
          { partModelId: null, description: "送料", qty: 1, unitPrice: 550 },
        ],
        total: 198110,
        tax: 18010,
      },
    });
  });

  it("領収書の消費税を入れたら、その値を使う", () => {
    const r = parsePurchaseInput({ ...good, tax: "18,009" }, today);
    expect(r.ok && r.value.tax).toBe(18009);
  });

  it("注文番号が空なら null", () => {
    const r = parsePurchaseInput({ ...good, orderNo: "  " }, today);
    expect(r.ok && r.value.orderNo).toBeNull();
  });

  it.each([
    [{ supplierId: "" }, "仕入先を選んでください。"],
    [{ orderedOn: "2026-02-30" }, "注文日を正しく入れてください。"],
    [{ orderedOn: "2026-11-02" }, "注文日が未来になっています。"],
    [{ paymentMethod: "bitcoin" }, "支払い方法を選んでください。"],
    [{ lines: [] }, "明細を1行以上入れてください。"],
    [{ tax: "abc" }, "うち消費税は円の数字で入れてください（空なら自動で計算します）。"],
    [{ tax: "999999" }, "うち消費税が合計より大きくなっています。"],
    [
      { lines: [{ partModelId: null, description: "送料", qty: "1", unitPrice: "550" }] },
      "部品の明細が1行もありません（送料だけの仕入れは登録できません）。",
    ],
    [{ lines: [{ partModelId: "none", description: "", qty: "1", unitPrice: "1" }] }, "1行目：部品を選んでください。"],
    [{ lines: [{ partModelId: null, description: " ", qty: "1", unitPrice: "1" }] }, "1行目：部品以外（送料など）は内容を書いてください。"],
    [{ lines: [{ partModelId: "3", description: "", qty: "0", unitPrice: "1" }] }, "1行目：数量は1〜999にしてください。"],
    [{ lines: [{ partModelId: "3", description: "", qty: "1.5", unitPrice: "1" }] }, "1行目：数量は1〜999にしてください。"],
    [{ lines: [{ partModelId: "3", description: "", qty: "1", unitPrice: "-100" }] }, "1行目：単価（税込）を円で入れてください。"],
    [{ lines: [{ partModelId: "3", description: "", qty: "1", unitPrice: "" }] }, "1行目：単価（税込）を円で入れてください。"],
  ])("%o → 「%s」", (patch, message) => {
    const r = parsePurchaseInput({ ...good, ...patch }, today);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors).toContain(message);
  });

  it("部品を選んでいない行は、そのことだけを知らせる（送料の注意を重ねて出さない）", () => {
    const r = parsePurchaseInput({ ...good, lines: [{ partModelId: "none", description: "", qty: "1", unitPrice: "1" }] }, today);
    expect(!r.ok && r.errors).toEqual(["1行目：部品を選んでください。", "部品の明細が1行もありません（送料だけの仕入れは登録できません）。"]);
  });

  it("明細が多すぎると断る", () => {
    const lines = Array.from({ length: 51 }, () => ({ partModelId: "3", description: "", qty: "1", unitPrice: "1" }));
    const r = parsePurchaseInput({ ...good, lines }, today);
    expect(!r.ok && r.errors).toContain("明細は50行までです。");
  });

  it("明細が配列でないなど、壊れた入力でも落ちずに断る", () => {
    expect(parsePurchaseInput({ ...good, lines: "x" }, today).ok).toBe(false);
    expect(parsePurchaseInput({ ...good, lines: [null] }, today).ok).toBe(false);
  });
});

describe("元箱の棚番", () => {
  it.each([
    ["b-07", "B-07"],
    ["Ｂ－０７", "B-07"],
    [" B ー 07 ", "B-07"],
  ])("%s → %s", (raw, expected) => {
    expect(normalizeBoxLocation(raw)).toBe(expected);
  });
});

describe("追跡番号をそろえる", () => {
  it.each([
    ["1234-5678-9012", "123456789012"],
    ["１２３４ ５６７８ ９０１２", "123456789012"],
    ["a123456789012a", "123456789012"], // 送り状のバーコード（Codabar）の前後の文字
    ["D123456789012B", "123456789012"],
    ["tba-123456789", "TBA123456789"],
    ["AB12", "AB12"],
  ])("%s → %s", (raw, expected) => {
    expect(normalizeTracking(raw)).toBe(expected);
  });

  it("追跡番号として使える形か", () => {
    expect(isTrackingNo("123456789012")).toBe(true);
    expect(isTrackingNo("12345")).toBe(false);
    expect(isTrackingNo("1234-5678")).toBe(false);
  });
});

describe("送料などを部品の原価に振り分ける", () => {
  it("比で分け、円未満は切り捨て、余りは端数の大きい行から1円ずつ。合計はぴったり合う", () => {
    expect(allocate(1000, [1, 1, 1])).toEqual([334, 333, 333]); // 端数が同じなら前の行から
    expect(allocate(800, [179600, 24492, 11800])).toEqual([665, 91, 44]); // 端数 .52 / .75 / .72
    expect(allocate(0, [5, 3])).toEqual([0, 0]);
    expect(allocate(7, [0, 0])).toEqual([4, 3]); // 重みがすべて 0 なら均等
    expect(allocate(5, [])).toEqual([]);
  });

  it("大きな額でも合計がずれない", () => {
    const w = [987654321, 123456789, 555555555, 1];
    const r = allocate(9_999_999, w);
    expect(r.reduce((a, b) => a + b, 0)).toBe(9_999_999);
    expect(r[3]).toBeLessThanOrEqual(1);
  });

  it("マイナスや小数は受けつけない", () => {
    expect(() => allocate(-1, [1])).toThrow();
    expect(() => allocate(1.5, [1])).toThrow();
    expect(() => allocate(1, [-1])).toThrow();
  });

  it("送料・手数料（部品以外の行）の税抜の合計を、部品の行に税抜の金額で振り分ける", () => {
    const lines = [
      { partModelId: 1, qty: 2, unitPrice: 98780 }, // 税抜 89,800 × 2
      { partModelId: null, qty: 1, unitPrice: 880 }, // 送料：税抜 800
      { partModelId: 2, qty: 3, unitPrice: 8980 }, // 税抜 8,164 × 3
      { partModelId: null, qty: 1, unitPrice: 330 }, // 代引き手数料：税抜 300
      { partModelId: 3, qty: 1, unitPrice: 12980 }, // 税抜 11,800
    ];
    const r = allocateExtras(lines);
    expect(r[1]).toBe(0);
    expect(r[3]).toBe(0);
    expect(r[0] + r[2] + r[4]).toBe(1100);
    expect(r).toEqual([915, 0, 125, 0, 60]);
  });

  it("送料がなければ 0、部品の単価が 0 円（無料の付属品）だけなら数で分ける", () => {
    expect(allocateExtras([{ partModelId: 1, qty: 1, unitPrice: 1000 }])).toEqual([0]);
    expect(
      allocateExtras([
        { partModelId: 1, qty: 1, unitPrice: 0 },
        { partModelId: 2, qty: 3, unitPrice: 0 },
        { partModelId: null, qty: 1, unitPrice: 440 },
      ]),
    ).toEqual([100, 300, 0]);
  });

  it("値引き・ポイントの行は部品の原価から引く。送料があれば差し引きし、合計はぴったり合う", () => {
    const part = (id: number, qty: number, unitPrice: number) => ({ partModelId: id, qty, unitPrice });
    const extra = (unitPrice: number) => ({ partModelId: null, qty: 1, unitPrice });
    // 値引き 1,100円（税抜 1,000円）を、税抜 20,000円と 10,000円の行に
    expect(allocateExtras([part(1, 2, 11000), part(2, 1, 11000), extra(-1100)])).toEqual([-667, -333, 0]);
    // 送料 880円（税抜 800円）と値引き 550円（税抜 500円）→ 差し引き 300円を足す
    expect(allocateExtras([part(1, 1, 11000), extra(880), extra(-550)])).toEqual([300, 0, 0]);
    // 送料 550円とポイント 550円 → 0
    expect(allocateExtras([part(1, 1, 11000), extra(550), extra(-550)])).toEqual([0, 0, 0]);
    // 無料の付属品（0円）からは引かない
    expect(allocateExtras([part(1, 1, 0), part(2, 1, 1100), extra(-110)])).toEqual([0, -100, 0]);
  });

  it("部品の額ちょうどの値引きまで。それより大きい値引き・0円の部品だけの値引きは断る", () => {
    const part = { partModelId: 1, qty: 1, unitPrice: 1100 };
    expect(allocateExtras([part, { partModelId: null, qty: 1, unitPrice: -1100 }])).toEqual([-1000, 0]);
    expect(() => allocateExtras([part, { partModelId: null, qty: 1, unitPrice: -1102 }])).toThrow("値引きが部品の額を超えています");
    expect(() => allocateExtras([{ ...part, unitPrice: 0 }, { partModelId: null, qty: 1, unitPrice: -10 }])).toThrow("値引きが部品の額を超えています");
  });

  it("どんな割り方でも、部品の行の原価はマイナスにならず、合計は値引きと合う", () => {
    for (let i = 1; i <= 300; i++) {
      const parts = [1, 2, 3].map((k) => ({ partModelId: k, qty: ((i * k) % 4) + 1, unitPrice: (i * 37 * k) % 991 }));
      const sum = parts.reduce((a, l) => a + lineExclTax(l), 0);
      const off = -Math.floor((sum * (i % 11)) / 10 / 1.1);
      const lines = [...parts, { partModelId: null, qty: 1, unitPrice: off }];
      if (-lineExclTax(lines[3]) > sum) continue;
      const out = allocateExtras(lines);
      expect(out.reduce((a, b) => a + b, 0)).toBe(off === 0 ? 0 : lineExclTax(lines[3]));
      parts.forEach((l, k) => expect(lineExclTax(l) + out[k]).toBeGreaterThanOrEqual(0));
    }
  });

  it("1個ずつに分けると、余りの個数だけ1円高い（DB の入荷と同じ決まり）", () => {
    expect(perUnitAlloc(665, 2)).toEqual({ low: 332, high: 333, highCount: 1 });
    expect(perUnitAlloc(91, 3)).toEqual({ low: 30, high: 31, highCount: 1 });
    expect(perUnitAlloc(90, 3)).toEqual({ low: 30, high: 30, highCount: 0 });
    // 値引き（マイナス）も、DB の分け方（-334・-333・-333）と同じ幅になる
    expect(perUnitAlloc(-1000, 3)).toEqual({ low: -334, high: -333, highCount: 2 });
  });
});

describe("仕入れの支払い", () => {
  it("カード・現金・その他は注文と同時に支払い済み。振込・代引きはあとで", () => {
    expect(["card", "cash", "other"].every(paidAtOrder)).toBe(true);
    expect(paidAtOrder("bank")).toBe(false);
    expect(paidAtOrder("cod")).toBe(false);
  });

  it("支払った日：空なら今日。全角の数字も読む。未来と注文日より前は断る", () => {
    expect(parsePaidOn("", "2026-10-01", "2026-11-01")).toEqual({ ok: true, value: "2026-11-01" });
    expect(parsePaidOn("２０２６-１０-０５", "2026-10-01", "2026-11-01")).toEqual({ ok: true, value: "2026-10-05" });
    expect(parsePaidOn("2026-10-01", "2026-10-01", "2026-11-01")).toEqual({ ok: true, value: "2026-10-01" });
    expect(parsePaidOn("2026-11-02", "2026-10-01", "2026-11-01")).toMatchObject({ ok: false });
    expect(parsePaidOn("2026-09-30", "2026-10-01", "2026-11-01")).toMatchObject({ ok: false });
    expect(parsePaidOn("2026-02-30", "2026-01-01", "2026-11-01")).toMatchObject({ ok: false });
  });
});

describe("届かない数", () => {
  it("0 から、まだ入荷していない数まで。全角も読む", () => {
    expect(parseCloseQty("2", 3, 1)).toEqual({ ok: true, value: 2 });
    expect(parseCloseQty("０", 3, 1)).toEqual({ ok: true, value: 0 });
    expect(parseCloseQty("3", 3, 1)).toMatchObject({ ok: false });
    expect(parseCloseQty("1.5", 3, 0)).toMatchObject({ ok: false });
    expect(parseCloseQty("", 3, 0)).toMatchObject({ ok: false });
  });
});

describe("下書きを確定するときの合計と消費税（自動でも手でも同じ）", () => {
  const lines = [{ qty: 2, unitPrice: 24_980 }, { qty: 3, unitPrice: 12_980 }]; // 88,900円
  it("合計が合えば、メールの消費税を使う。書いてなければ計算する", () => {
    expect(draftTotals(lines, { total: 88_900, tax: 8_081 })).toEqual({ total: 88_900, tax: 8_081, mismatchedMailTotal: null, note: null });
    expect(draftTotals(lines, { total: 88_900, tax: null }).tax).toBe(8_082);
    expect(draftTotals(lines, { total: 88_900, tax: 99_999 }).tax).toBe(8_082); // おかしな税額は使わない
  });
  it("合わなければ明細の合計にし、メールの消費税は使わず、両方の金額を文に残す", () => {
    expect(draftTotals(lines, { total: 80_000, tax: 7_273 })).toEqual({
      total: 88_900, tax: 8_082, mismatchedMailTotal: 80_000, note: "明細の合計（88,900円）がメールの合計（80,000円）と合いません。明細の合計で登録しました。",
    });
  });
  it("メールの合計が読めなければ、税額だけ読めていても計算する。ちがいとは見なさない", () => {
    expect(draftTotals(lines, { total: null, tax: 7_273 })).toEqual({ total: 88_900, tax: 8_082, mismatchedMailTotal: null, note: null });
  });
});
