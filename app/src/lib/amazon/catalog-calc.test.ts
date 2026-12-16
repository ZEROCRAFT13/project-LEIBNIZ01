// カタログ検索の返事を読み、競合の候補にする（DB・通信なし。商品名・ブランドは作ったダミー）
import { describe, expect, it } from "vitest";
import { competitorCandidates, parseCatalogSearch } from "@/lib/amazon/catalog-calc";

describe("カタログ検索", () => {
  it("返事を読む：形のちがう ASIN・重なりは落とす。名前は空白をそろえて150字まで", () => {
    expect(
      parseCatalogSearch({
        items: [
          { asin: "b0zzcomp01", summaries: [{ itemName: "ゲーミングPC　RTX 5070", brand: "OTHER" }] },
          { asin: "B0ZZCOMP01", summaries: [{ itemName: "重なり" }] },
          { asin: "123" },
          { asin: "B0ZZCOMP02", summaries: [{ itemName: "x".repeat(200), brandName: "B2" }] },
        ],
      }),
    ).toEqual([
      { asin: "B0ZZCOMP01", title: "ゲーミングPC RTX 5070", brand: "OTHER" },
      { asin: "B0ZZCOMP02", title: "x".repeat(150), brand: "B2" },
    ]);
    expect(parseCatalogSearch(null)).toEqual([]);
  });

  it("競合の候補：自社の ASIN・自社のブランド（設定のブランドと、検索に出た自社の ASIN のブランド）・名前のないものを外し、検索ごとに混ぜる", () => {
    const a = [
      { asin: "B0ZZOWN001", title: "自社", brand: "ZB PC" },
      { asin: "B0ZZCOMP01", title: "他社1", brand: "A" },
      { asin: "B0ZZCOMP02", title: "自社ブランド", brand: "zb pc" },
    ];
    const b = [
      { asin: "B0ZZCOMP03", title: "他社3", brand: "B" },
      { asin: "B0ZZCOMP01", title: "他社1", brand: "A" },
      { asin: "B0ZZCOMP04", title: "", brand: "C" },
      { asin: "B0ZZCOMP05", title: "設定のブランド", brand: "DUMMY BRAND" },
    ];
    expect(competitorCandidates([a, b], ["b0zzown001"], ["dummy brand"]).map((i) => i.asin)).toEqual(["B0ZZCOMP03", "B0ZZCOMP01"]);
    expect(competitorCandidates([a, b], [], [], 1)).toHaveLength(1);
  });
});
