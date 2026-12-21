// 部品の名前だけの検索語句 → 小物のキーワード候補（計算だけ。名前は作ったダミー）
import { describe, expect, it } from "vitest";
import { routeComponentTerms } from "@/lib/amazon-ads/component-route-calc";

const tokens = ["5070", "7800x3d", "14600kf"];
const parts = [
  { id: 1, code: "ZB-P-CBL", name: "RTX 5070 用 補助電源ケーブル" },
  { id: 2, code: "ZB-P-BRK", name: "グラボ支え棒" },
  { id: 3, code: "ZB-P-COOL", name: "7800X3D 対応 CPUクーラー" },
];

describe("routeComponentTerms", () => {
  it("部品の名前だけの語句を、同じ型番を名前に含む小物に回す。PC の語句・ブランド名は回さない", () => {
    const r = routeComponentTerms(
      [
        { term: "RTX 5070 価格", clicks: 4, impressions: 100, orders: 0 },
        { term: "rtx  5070 価格", clicks: 2, impressions: 50, orders: 0 }, // 表記ゆれはまとめる
        { term: "5070 ゲーミングpc", clicks: 9, impressions: 300, orders: 1 },
        { term: "ryzen 7 7800x3d", clicks: 6, impressions: 80, orders: 0 },
        { term: "zerobit 5070", clicks: 3, impressions: 40, orders: 0 },
        { term: "14600kf", clicks: 5, impressions: 60, orders: 0 }, // 名前に含む小物がない
      ],
      tokens,
      ["ZEROBIT"],
      parts,
      new Set(["ryzen 7 7800x3d"]),
    );
    expect(r.map((x) => [x.term, x.clicks, x.skus.map((s) => s.id), x.already])).toEqual([
      ["rtx 5070 価格", 6, [1], false],
      ["ryzen 7 7800x3d", 6, [3], true],
    ]);
  });

  it("型番がなければ何も出さない", () => {
    expect(routeComponentTerms([{ term: "rtx 5070", clicks: 1, impressions: 1, orders: 0 }], [], [], parts)).toEqual([]);
  });
});
