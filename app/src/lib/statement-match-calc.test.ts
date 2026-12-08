// 明細と仕入れの照合の決め方（ダミーの明細・仕入れ）
import { describe, expect, it } from "vitest";
import {
  autoMatches,
  findCandidates,
  inWindow,
  normalizeStatementText,
  parseStatementName,
  suppliersInDescription,
} from "@/lib/statement-match-calc";

const names = [
  { supplierId: 1, pattern: "テストショップ" },
  { supplierId: 2, pattern: "AMAZON.CO.JP" },
];

describe("明細に出る名前", () => {
  it("全角半角・大小文字・空白をそろえて比べる", () => {
    expect(normalizeStatementText(" ﾃｽﾄ ｼｮｯﾌﾟ ")).toBe("テストショップ");
    expect(normalizeStatementText("Ａｍａｚｏｎ．ｃｏ．ｊｐ")).toBe("AMAZON.CO.JP");
    expect(suppliersInDescription("ｶ-ﾄﾞ ﾃｽﾄｼｮｯﾌﾟ 11/20", names)).toEqual([1]);
    expect(suppliersInDescription("amazon.co.jp 発送分", names)).toEqual([2]);
    expect(suppliersInDescription("フリコミ ヤマダ", names)).toEqual([]);
  });

  it("登録する名前は2〜100文字", () => {
    expect(parseStatementName(" ﾄﾞｽﾊﾟﾗ ")).toEqual({ ok: true, value: "ドスパラ" });
    expect(parseStatementName("ア")).toMatchObject({ ok: false });
    expect(parseStatementName("ア".repeat(101))).toMatchObject({ ok: false });
  });
});

describe("候補と自動の照合", () => {
  const purchases = [
    { id: 10, supplierId: 1, orderedOn: "2026-11-19", total: 13960, matched: 0 },
    { id: 11, supplierId: 1, orderedOn: "2026-11-01", total: 13960, matched: 0 }, // 14日を過ぎる
    { id: 20, supplierId: 2, orderedOn: "2026-11-18", total: 20000, matched: 0 }, // 発送ごとに請求
    { id: 30, supplierId: 3, orderedOn: "2026-11-18", total: 5500, matched: 0 }, // 名前を登録していない店
  ];

  it("日付は注文日から14日まで（当日も含む）", () => {
    expect(inWindow("2026-11-19", "2026-11-19")).toBe(true);
    expect(inWindow("2026-11-19", "2026-12-03")).toBe(true);
    expect(inWindow("2026-11-19", "2026-12-04")).toBe(false);
    expect(inWindow("2026-11-19", "2026-11-18")).toBe(false);
  });

  it("名前が合う仕入先の、残りがぴったりの仕入れが候補。残りより小さければ一部の候補", () => {
    expect(findCandidates({ id: 1, txnDate: "2026-11-20", amount: 13960, description: "テストショップ" }, purchases, names)).toEqual({
      suppliers: [1],
      exact: [10],
      partial: [],
    });
    expect(findCandidates({ id: 2, txnDate: "2026-11-20", amount: 8000, description: "AMAZON.CO.JP" }, purchases, names)).toEqual({
      suppliers: [2],
      exact: [],
      partial: [20],
    });
  });

  it("名前が分からない明細は、残りがぴったりの仕入れだけを候補に出す（自動では結ばない）", () => {
    const line = { id: 3, txnDate: "2026-11-20", amount: 5500, description: "ﾐﾄｳﾛｸ ｼｮｯﾌﾟ" };
    expect(findCandidates(line, purchases, names)).toEqual({ suppliers: [], exact: [30], partial: [] });
    expect(autoMatches([line], purchases, names)).toEqual([]);
  });

  it("ぴったりの候補が1つなら自動で結ぶ。発送ごとの請求は、合計に届く最後の1枚だけが自動になる", () => {
    const lines = [
      { id: 1, txnDate: "2026-11-20", amount: 13960, description: "テストショップ" },
      { id: 2, txnDate: "2026-11-19", amount: 8000, description: "AMAZON.CO.JP" },
      { id: 3, txnDate: "2026-11-22", amount: 12000, description: "AMAZON.CO.JP" },
    ];
    // 2 は一部（人が選ぶ）。3 は 12,000 で、残り 20,000 にはぴったりでなく一部なので人が選ぶ
    expect(autoMatches(lines, purchases, names)).toEqual([{ lineId: 1, purchaseId: 10 }]);
    // 1枚目を人が結んだあとなら、2枚目（残り 12,000）はぴったりで自動
    const after = purchases.map((p) => (p.id === 20 ? { ...p, matched: 8000 } : p));
    expect(autoMatches([lines[2]], after, names)).toEqual([{ lineId: 3, purchaseId: 20 }]);
  });

  it("同じ額の仕入れが2つあれば人が選ぶ。同じ明細が2回来ても二重に結ばない", () => {
    const twin = [...purchases, { id: 12, supplierId: 1, orderedOn: "2026-11-20", total: 13960, matched: 0 }];
    expect(autoMatches([{ id: 1, txnDate: "2026-11-21", amount: 13960, description: "テストショップ" }], twin, names)).toEqual([]);
    const dup = [
      { id: 1, txnDate: "2026-11-20", amount: 13960, description: "テストショップ" },
      { id: 2, txnDate: "2026-11-20", amount: 13960, description: "テストショップ" },
    ];
    expect(autoMatches(dup, purchases, names)).toEqual([{ lineId: 1, purchaseId: 10 }]);
  });
});

describe("自動の照合（同じ店にほかの注文があるとき）", () => {
  it("額の大きい注文がほかにあっても、ぴったりが1つなら結ぶ", () => {
    const ps = [
      { id: 1, supplierId: 1, orderedOn: "2026-11-28", total: 8980, matched: 0 },
      { id: 2, supplierId: 1, orderedOn: "2026-11-29", total: 15000, matched: 0 },
    ];
    expect(autoMatches([{ id: 9, txnDate: "2026-11-29", amount: 8980, description: "テストショップ" }], ps, names)).toEqual([
      { lineId: 9, purchaseId: 1 },
    ]);
  });
});
