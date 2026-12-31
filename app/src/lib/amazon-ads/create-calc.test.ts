// 新しい広告の作成：入力の確かめ方と、Ads API v1 に送る中身（作ったダミーの値）
import { describe, expect, it } from "vitest";
import {
  parseEndsAt,
  parseExtraGroupsForm,
  adChunks,
  createAdBody,
  createAdGroupBody,
  createCampaignBody,
  createdId,
  createdTargets,
  createKeywordsBody,
  defaultCampaignName,
  parseDraftForm,
  parseKeywordLines,
} from "@/lib/amazon-ads/create-calc";

describe("キーワードの欄", () => {
  it("「キーワード, 一致の種類, 入札」。種類を省くと完全一致、入札を省くと null。全角はそろえる", () => {
    expect(parseKeywordLines("ゲーミングpc, 完全一致, 60\nｒｔｘ５０７０　ｐｃ，フレーズ\nゲーミングパソコン, broad\n\n静音pc")).toEqual({
      ok: true,
      keywords: [
        { keyword: "ゲーミングpc", matchType: "EXACT", bid: 60 },
        { keyword: "rtx5070 pc", matchType: "PHRASE", bid: null },
        { keyword: "ゲーミングパソコン", matchType: "BROAD", bid: null },
        { keyword: "静音pc", matchType: "EXACT", bid: null },
      ],
    });
  });
  it("一致の種類・入札がおかしい、同じものが重なる、長すぎるときは何行目かを言って止める", () => {
    expect(parseKeywordLines("a, ぜんぶ")).toMatchObject({ ok: false, message: expect.stringContaining("1行目") });
    expect(parseKeywordLines("a\nb, 完全一致, 1")).toMatchObject({ ok: false, message: expect.stringContaining("2行目：入札") });
    expect(parseKeywordLines("PC\npc")).toMatchObject({ ok: false, message: expect.stringContaining("重なって") });
    expect(parseKeywordLines("x".repeat(81))).toMatchObject({ ok: false });
  });
});

describe("下書きの入力", () => {
  const base = { targeting: "manual", name: " テスト  キャンペーン ", listingId: "3", dailyBudget: "1,000", defaultBid: "50", keywords: "ゲーミングpc" };
  it("値をそろえて確かめる。オートのキーワードは捨てる", () => {
    expect(parseDraftForm(base)).toEqual({
      ok: true,
      value: { targeting: "manual", name: "テスト キャンペーン", listingId: 3, listingIds: [3], dailyBudget: 1000, defaultBid: 50, keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", bid: null }] },
    });
    expect(parseDraftForm({ ...base, targeting: "auto" })).toMatchObject({ ok: true, value: { keywords: [] } });
  });
  it("予算は100円以上、入札は2円以上、マニュアルはキーワードが要る", () => {
    expect(parseDraftForm({ ...base, dailyBudget: "99" })).toMatchObject({ ok: false });
    expect(parseDraftForm({ ...base, defaultBid: "1" })).toMatchObject({ ok: false });
    expect(parseDraftForm({ ...base, keywords: "  " })).toMatchObject({ ok: false, message: expect.stringContaining("1つ以上") });
    expect(parseDraftForm({ ...base, targeting: "dsp" })).toMatchObject({ ok: false });
  });
  it("名前の初期値", () => {
    expect(defaultCampaignName("ZB-G5060-R5", "auto", "2026-12-16")).toBe("ZB-G5060-R5 SPオート 2026-12");
  });
});

describe("Ads API v1 に送る中身と返事", () => {
  it("キャンペーン：オートは autoCreateTargets。予算は毎日・円", () => {
    expect(createCampaignBody({ name: "テスト", targeting: "auto", dailyBudget: 1000 }, new Date("2026-12-16T03:04:05.678Z"))).toEqual({
      campaigns: [
        {
          adProduct: "SPONSORED_PRODUCTS",
          name: "テスト",
          state: "ENABLED",
          marketplaceScope: "SINGLE_MARKETPLACE",
          countries: ["JP"],
          startDateTime: "2026-12-16T03:04:05Z",
          autoCreationSettings: { autoCreateTargets: true },
          budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: 1000 } } } }],
        },
      ],
    });
  });
  it("広告グループ・広告（出品 SKU）・キーワード", () => {
    expect(createAdGroupBody("1", "グループ", 50)).toEqual({ adGroups: [{ adProduct: "SPONSORED_PRODUCTS", campaignId: "1", name: "グループ", state: "ENABLED", bid: { defaultBid: 50 } }] });
    expect(createAdBody("2", "ZB-G5060-R5-FBA").ads[0].creative).toEqual({
      productCreative: { productCreativeSettings: { advertisedProduct: { productId: "ZB-G5060-R5-FBA", productIdType: "SKU" } } },
    });
    expect(createKeywordsBody("2", [{ keyword: "a", matchType: "PHRASE", bid: null }, { keyword: "b", matchType: "EXACT", bid: 70 }], 50).targets.map((t) => t.bid)).toEqual([{ bid: 50 }, { bid: 70 }]);
  });
  it("返事から ID を取り出す。キーワードは一部だけ作れたことも分かる", () => {
    expect(createdId({ success: [{ index: 0, campaign: { campaignId: "123" } }] }, "campaign", "campaignId")).toEqual({ ok: true, id: "123" });
    expect(createdId({ success: [], error: [{ index: 0, errors: [{ message: "name too long" }] }] }, "campaign", "campaignId")).toEqual({ ok: false, error: "name too long" });
    expect(createdTargets({ success: [{ index: 0 }, { index: 2 }], error: [{ index: 1, errors: [{ message: "invalid keyword" }] }] })).toEqual({ done: [0, 2], error: "invalid keyword" });
  });
});

import { keywordRecRequest, parseKeywordRecs } from "@/lib/amazon-ads/create-calc";

describe("おすすめキーワード", () => {
  it("ASIN から、クリックの多い順に100件まで（日本語）", () => {
    expect(keywordRecRequest("B0ZBDUMMY1")).toEqual({ recommendationType: "KEYWORDS_FOR_ASINS", asins: ["B0ZBDUMMY1"], maxRecommendations: 100, sortDimension: "CLICKS", locale: "ja_JP", bidsEnabled: true });
  });
  it("一致の種類ごとのおすすめ入札（中央値、なければ bid）を円の整数に。同じ語はまとめる", () => {
    expect(
      parseKeywordRecs({
        keywordTargetList: [
          { keyword: "ゲーミングｐｃ", bidInfo: [{ matchType: "EXACT", bid: 61.4, suggestedBid: { rangeMedian: 58.6 } }, { matchType: "BROAD", bid: 45 }] },
          { keyword: "ゲーミングPC", matchType: "PHRASE", bid: 50 },
          { keyword: "", bidInfo: [] },
          { keyword: "rtx5070", bidInfo: [{ matchType: "EXACT", bid: 0.5 }, { matchType: "AUTO", bid: 30 }] },
        ],
      }),
    ).toEqual([
      { keyword: "ゲーミングpc", bids: { EXACT: 59, BROAD: 45, PHRASE: 50 } },
      { keyword: "rtx5070", bids: { EXACT: 2 } },
    ]);
    expect(parseKeywordRecs(null)).toEqual([]);
  });
});

import { parseSdForm, sdAdGroupBody, sdCampaignBody, sdCreatedIds, sdExpression, sdProductAdBody, sdTargetKey, sdTargetsBody } from "@/lib/amazon-ads/create-calc";

describe("SD の下書き", () => {
  const base = { name: "テスト SD", listingId: "3", dailyBudget: "1000", defaultBid: "40", asins: "", lookback: "30" };
  it("商品ターゲティング：似ている商品と、指定した ASIN（そろえて重なりを消す）", () => {
    const r = parseSdForm({ ...base, tactic: "T00020", kinds: ["similar_product", "asin", "views_exact"], asins: "b0abcdefgh, B0ABCDEFGH\nB0ZZZZZZZ1" });
    expect(r).toEqual({
      ok: true,
      value: { name: "テスト SD", listingId: 3, listingIds: [3], dailyBudget: 1000, defaultBid: 40, tactic: "T00020", targets: [{ kind: "similar_product" }, { kind: "asin", value: "B0ABCDEFGH" }, { kind: "asin", value: "B0ZZZZZZZ1" }] },
    });
    expect(parseSdForm({ ...base, tactic: "T00020", kinds: ["asin"], asins: "X123" })).toMatchObject({ ok: false, message: expect.stringContaining("X123") });
    expect(parseSdForm({ ...base, tactic: "T00020", kinds: [] })).toMatchObject({ ok: false });
  });
  it("オーディエンス：見た人・似た商品を見た人・買った人に、さかのぼる日数を付ける", () => {
    expect(parseSdForm({ ...base, tactic: "T00030", kinds: ["views_exact", "purchases_exact", "asin"], lookback: "90" })).toMatchObject({
      ok: true,
      value: { tactic: "T00030", targets: [{ kind: "views_exact", lookback: 90 }, { kind: "purchases_exact", lookback: 90 }] },
    });
    expect(parseSdForm({ ...base, tactic: "T00030", kinds: ["views_exact"], lookback: "45" })).toMatchObject({ ok: false });
  });
  it("SD の API に送る中身", () => {
    expect(sdCampaignBody({ name: "x", tactic: "T00030", dailyBudget: 1000 }, "2026-12-16")).toEqual([
      { name: "x", tactic: "T00030", startDate: "20261216", state: "enabled", budget: 1000, budgetType: "daily", costType: "cpc" },
    ]);
    expect(sdAdGroupBody("11", "g", 40)).toEqual([{ campaignId: 11, name: "g", defaultBid: 40, bidOptimization: "clicks", state: "enabled" }]);
    expect(sdProductAdBody("11", "22", "ZB-G5060-R5-FBA")).toEqual([{ campaignId: 11, adGroupId: 22, sku: "ZB-G5060-R5-FBA", state: "enabled" }]);
    expect(sdExpression({ kind: "views_similar", lookback: 14 })).toEqual([{ type: "views", value: [{ type: "similarProduct" }, { type: "lookback", value: "14" }] }]);
    expect(sdTargetsBody("22", [{ kind: "asin", value: "B0ABCDEFGH" }], 40)).toEqual([
      { adGroupId: 22, state: "enabled", expressionType: "manual", bid: 40, expression: [{ type: "asinSameAs", value: "B0ABCDEFGH" }] },
    ]);
    expect(sdTargetKey({ kind: "views_exact", lookback: 30 })).toBe("views_exact:30");
  });
  it("SD の返事：成功の ID と、失敗の理由", () => {
    expect(sdCreatedIds([{ code: "SUCCESS", targetId: 1 }, { code: "INVALID_ARGUMENT", description: "bad asin" }], "targetId")).toEqual({ ids: ["1", null], error: "bad asin" });
    expect(sdCreatedIds([], "campaignId")).toMatchObject({ ids: [], error: expect.any(String) });
  });
});

describe("SB（動画）の下書きと送る中身", () => {
  const sbBase = {
    name: "テスト SB動画",
    listingId: "3",
    dailyBudget: "2000",
    defaultBid: "60",
    keywords: "ゲーミングpc, 完全一致\nrtx pc, フレーズ一致, 80",
    brandEntityId: "ENTITY1TEST",
    brandName: "テストブランド",
    video: "amzn1.assetlibrary.asset1.v111|version_v1",
    logo: "",
    headline: "",
    landingUrl: "",
  };
  it("動画：ブランド・動画・キーワードが要る（ロゴ・見出しは要らない）", async () => {
    const { parseSbForm } = await import("./create-calc");
    expect(parseSbForm({ ...sbBase, format: "video" })).toMatchObject({
      ok: true,
      value: {
        format: "video", listingId: 3, dailyBudget: 2000, defaultBid: 60, brandEntityId: "ENTITY1TEST", brandName: "テストブランド",
        video: { assetId: "amzn1.assetlibrary.asset1.v111", version: "version_v1" }, logo: null, headline: null, landingUrl: null,
        keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", bid: null }, { keyword: "rtx pc", matchType: "PHRASE", bid: 80 }],
      },
    });
    expect(parseSbForm({ ...sbBase, format: "video", keywords: "" })).toEqual({ ok: false, message: "SB にはキーワードを1つ以上入れてください。" });
    expect(parseSbForm({ ...sbBase, format: "video", video: "" })).toMatchObject({ ok: false, message: expect.stringContaining("動画") });
    expect(parseSbForm({ ...sbBase, format: "video", video: "a|b|c" })).toMatchObject({ ok: false });
    expect(parseSbForm({ ...sbBase, format: "video", brandEntityId: "" })).toMatchObject({ ok: false, message: expect.stringContaining("ブランド") });
    expect(parseSbForm({ ...sbBase, format: "carousel" })).toMatchObject({ ok: false });
  });
  it("ブランド動画：ロゴ・見出し（50文字まで）・Amazon のストアの URL も要る", async () => {
    const { parseSbForm } = await import("./create-calc");
    const bv = { ...sbBase, format: "brand_video", logo: "amzn1.assetlibrary.asset1.l222|version_v2", headline: "組みたてたばかりの PC", landingUrl: "https://www.amazon.co.jp/stores/page/ABCDEF" };
    expect(parseSbForm(bv)).toMatchObject({ ok: true, value: { logo: { assetId: "amzn1.assetlibrary.asset1.l222", version: "version_v2" }, headline: "組みたてたばかりの PC" } });
    expect(parseSbForm({ ...bv, logo: "" })).toMatchObject({ ok: false, message: expect.stringContaining("ロゴ") });
    expect(parseSbForm({ ...bv, headline: "あ".repeat(51) })).toMatchObject({ ok: false, message: expect.stringContaining("見出し") });
    expect(parseSbForm({ ...bv, landingUrl: "https://example.com/stores/x" })).toMatchObject({ ok: false, message: expect.stringContaining("ストア") });
    expect(parseSbForm({ ...bv, landingUrl: "http://www.amazon.co.jp/stores/x" })).toMatchObject({ ok: false });
  });
  it("キャンペーン（ブランド・クリック課金）・広告グループ・動画の広告・キーワード", async () => {
    const { sbCampaignBody, sbAdGroupBody, sbAdBody, sbKeywordsBody } = await import("./create-calc");
    const rest = { landingType: null, asins: [], cards: [] };
    expect(sbCampaignBody({ name: "x", dailyBudget: 2000, brandEntityId: "ENTITY1TEST" }, new Date("2026-12-16T03:04:05.678Z"))).toEqual({
      campaigns: [
        {
          adProduct: "SPONSORED_BRANDS", name: "x", state: "ENABLED", costType: "CPC", marketplaceScope: "SINGLE_MARKETPLACE", countries: ["JP"],
          startDateTime: "2026-12-16T03:04:05Z", brandId: "ENTITY1TEST",
          budgets: [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: 2000 } } } }],
        },
      ],
    });
    expect(sbAdGroupBody("11", "g")).toEqual({ adGroups: [{ adProduct: "SPONSORED_BRANDS", campaignId: "11", name: "g", state: "ENABLED" }] });
    const v = { assetId: "amzn1.assetlibrary.asset1.v111", version: "version_v1" };
    expect(sbAdBody("22", { name: "x", format: "video", brandName: "B", video: v, logo: null, headline: null, landingUrl: null, ...rest }, "B0ZBDUMMY1")).toEqual({
      ads: [
        {
          adGroupId: "22", adProduct: "SPONSORED_BRANDS", adType: "COMPONENT", name: "x", state: "ENABLED",
          creative: {
            componentCreative: {
              productVideoSettings: {
                videos: [{ assetId: "amzn1.assetlibrary.asset1.v111", assetVersion: "version_v1" }],
                products: [{ productId: "B0ZBDUMMY1", productIdType: "ASIN" }],
                landingPage: { landingPageType: "DETAIL_PAGE" },
              },
            },
          },
        },
      ],
    });
    const bv = sbAdBody(
      "22",
      { name: "x", format: "brand_video", brandName: "B", video: v, logo: { assetId: "l", version: "v2" }, headline: "見出し", landingUrl: "https://www.amazon.co.jp/stores/page/A", ...rest },
      "B0ZBDUMMY1",
    );
    expect(bv.ads[0].creative.componentCreative.productVideoSettings).toMatchObject({
      brand: "B", brandLogos: [{ assetId: "l", assetVersion: "v2" }], headlines: ["見出し"],
      landingPage: { landingPageType: "STORE", landingPageUrl: "https://www.amazon.co.jp/stores/page/A" },
    });
    expect(sbKeywordsBody("22", [{ keyword: "pc", matchType: "EXACT", bid: null }], 60)).toEqual({
      targets: [{ adGroupId: "22", adProduct: "SPONSORED_BRANDS", negative: false, state: "ENABLED", targetType: "KEYWORD", bid: { bid: 60 }, targetDetails: { keywordTarget: { keyword: "pc", matchType: "EXACT" } } }],
    });
  });
  it("ブランドと素材の一覧を読む（使えるものだけ・形のちがうものは捨てる）", async () => {
    const { parseBrands, parseAssets, assetSearchBody } = await import("./create-calc");
    expect(parseBrands([{ brandId: "1", brandEntityId: "ENTITY1TEST", brandRegistryName: "テストブランド" }, { brandEntityId: "ENTITY1TEST", brandRegistryName: "重なり" }, { brandRegistryName: "IDなし" }])).toEqual([
      { entityId: "ENTITY1TEST", name: "テストブランド" },
    ]);
    expect(parseBrands({})).toEqual([]);
    expect(
      parseAssets({
        assetList: [
          { assetId: "amzn1.assetlibrary.asset1.v111", version: "version_v1", name: "新作PC 15秒", status: "ACTIVE", fileMetadata: { duration: 15, resolutionWidth: 1920, resolutionHeight: 1080 }, storageLocationUrls: { defaultUrl: "https://example.com/v.mp4" } },
          { assetId: "amzn1.assetlibrary.asset1.v222", version: "version_v1", name: "審査中", status: "PROCESSING" },
          { assetId: "bad id with space", version: "v1" },
          { assetId: "amzn1.assetlibrary.asset1.v333", version: "version_v3", fileMetadata: { duration: 30000 }, storageLocationUrls: { defaultUrl: "javascript:alert(1)" } },
        ],
      }),
    ).toEqual([
      { assetId: "amzn1.assetlibrary.asset1.v111", version: "version_v1", name: "新作PC 15秒", durationSec: 15, width: 1920, height: 1080, url: "https://example.com/v.mp4" },
      { assetId: "amzn1.assetlibrary.asset1.v333", version: "version_v3", name: "amzn1.assetlibrary.asset1.v333", durationSec: 30, width: null, height: null, url: null },
    ]);
    expect(assetSearchBody("logo").filterCriteria.valueFilters).toEqual([
      { valueField: "ASSET_TYPE", values: ["IMAGE"] },
      { valueField: "ASSET_SUB_TYPE", values: ["LOGO"] },
    ]);
  });
});

describe("SB のコレクション・ストアスポットライト", () => {
  const base = {
    name: "テスト SB", listingId: "3", dailyBudget: "2000", defaultBid: "60", keywords: "ゲーミングpc", brandEntityId: "ENTITY1TEST", brandName: "テストブランド",
    video: "", logo: "", headline: "", landingUrl: "",
  };
  const cards = [
    { asin: "B0TEST0001", headline: "RTX 5060 モデル", url: "https://www.amazon.co.jp/stores/page/P1" },
    { asin: "b0test0002", headline: "RTX 5070 モデル", url: "https://www.amazon.co.jp/stores/page/P2" },
    { asin: "B0TEST0003", headline: "白いケース", url: "https://www.amazon.co.jp/stores/page/P3" },
  ];
  it("コレクション（商品を選ぶ）：ASIN 3〜10件と行き先。ロゴはなくてよい。動画は要らない", async () => {
    const { parseSbForm } = await import("./create-calc");
    const ok = parseSbForm({ ...base, format: "collection_manual", asins: "B0TEST0001, B0TEST0002\nb0test0003 B0TEST0001", landingType: "ASIN_LIST" });
    expect(ok).toMatchObject({ ok: true, value: { format: "collection_manual", asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"], landingType: "ASIN_LIST", landingUrl: null, logo: null, video: null } });
    expect(parseSbForm({ ...base, format: "collection_manual", asins: "B0TEST0001 B0TEST0002", landingType: "ASIN_LIST" })).toMatchObject({ ok: false, message: expect.stringContaining("3〜10件") });
    expect(parseSbForm({ ...base, format: "collection_manual", asins: "B0TEST0001 B0TEST0002 X1", landingType: "ASIN_LIST" })).toMatchObject({ ok: false, message: expect.stringContaining("X1") });
    expect(parseSbForm({ ...base, format: "collection_manual", asins: "B0TEST0001 B0TEST0002 B0TEST0003", landingType: "STORE" })).toMatchObject({ ok: false, message: expect.stringContaining("ストア") });
    expect(parseSbForm({ ...base, format: "collection_manual", asins: "B0TEST0001 B0TEST0002 B0TEST0003", landingType: "STORE", landingUrl: "https://www.amazon.co.jp/stores/page/A", logo: "l1|v1" })).toMatchObject({
      ok: true, value: { landingType: "STORE", landingUrl: "https://www.amazon.co.jp/stores/page/A", logo: { assetId: "l1", version: "v1" } },
    });
    expect(parseSbForm({ ...base, format: "collection_manual", asins: "B0TEST0001 B0TEST0002 B0TEST0003" })).toMatchObject({ ok: false, message: expect.stringContaining("行き先") });
  });
  it("コレクション（Amazon が選ぶ）：ブランドとキーワードだけ", async () => {
    const { parseSbForm } = await import("./create-calc");
    expect(parseSbForm({ ...base, format: "collection_auto", headline: "使わない", landingUrl: "https://www.amazon.co.jp/stores/x" })).toMatchObject({
      ok: true, value: { format: "collection_auto", asins: [], headline: null, landingUrl: null, landingType: null },
    });
  });
  it("ストアスポットライト：ロゴ・見出し・ストアの URL と、ちがうページのカード3つ", async () => {
    const { parseSbForm } = await import("./create-calc");
    const sp = { ...base, format: "spotlight", logo: "l1|v1", headline: "ZERO-BIT のPC", landingUrl: "https://www.amazon.co.jp/stores/page/TOP", cards };
    expect(parseSbForm(sp)).toMatchObject({ ok: true, value: { cards: [{ asin: "B0TEST0001" }, { asin: "B0TEST0002", headline: "RTX 5070 モデル" }, { asin: "B0TEST0003" }] } });
    expect(parseSbForm({ ...sp, logo: "" })).toMatchObject({ ok: false, message: expect.stringContaining("ロゴ") });
    expect(parseSbForm({ ...sp, cards: cards.slice(0, 2) })).toMatchObject({ ok: false, message: expect.stringContaining("3つ") });
    expect(parseSbForm({ ...sp, cards: [cards[0], { ...cards[1], url: "https://example.com/x" }, cards[2]] })).toMatchObject({ ok: false, message: expect.stringContaining("カード2") });
    expect(parseSbForm({ ...sp, cards: [cards[0], cards[0], cards[2]] })).toMatchObject({ ok: false, message: expect.stringContaining("ちがうストアのページ") });
  });
  it("Ads API v1 に送る広告の中身（形ごと）", async () => {
    const { sbCreative } = await import("./create-calc");
    const common = { name: "x", brandName: "B", video: null, headline: null, landingUrl: null, landingType: null, asins: [], cards: [], logo: null };
    expect(sbCreative({ ...common, format: "collection_manual", asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"], landingType: "ASIN_LIST" }, "B0ZBDUMMY1")).toEqual({
      manualCollectionSettings: {
        sharedSettings: { brand: "B" },
        productInclusions: ["B0TEST0001", "B0TEST0002", "B0TEST0003"].map((a) => ({ productId: a, productIdType: "ASIN" })),
        landingPage: { landingPageType: "ASIN_LIST" },
      },
    });
    expect(sbCreative({ ...common, format: "collection_auto", logo: { assetId: "l1", version: "v1" } }, "B0ZBDUMMY1")).toEqual({
      autoCollectionSettings: { sharedSettings: { brand: "B", brandLogos: { assetId: "l1", assetVersion: "v1" } } },
    });
    const sp = sbCreative(
      { ...common, format: "spotlight", logo: { assetId: "l1", version: "v1" }, headline: "見出し", landingUrl: "https://www.amazon.co.jp/stores/page/TOP", cards: cards.map((c) => ({ ...c, asin: c.asin.toUpperCase() })) },
      "B0ZBDUMMY1",
    );
    expect(sp).toEqual({
      storeSpotlightSettings: {
        brand: "B",
        brandLogos: [{ assetId: "l1", assetVersion: "v1" }],
        headlines: ["見出し"],
        landingPage: { landingPageType: "STORE", landingPageUrl: "https://www.amazon.co.jp/stores/page/TOP" },
        cards: [
          { headline: "RTX 5060 モデル", products: { productId: "B0TEST0001", productIdType: "ASIN" }, landingPage: { landingPageType: "STORE", landingPageUrl: "https://www.amazon.co.jp/stores/page/P1" } },
          { headline: "RTX 5070 モデル", products: { productId: "B0TEST0002", productIdType: "ASIN" }, landingPage: { landingPageType: "STORE", landingPageUrl: "https://www.amazon.co.jp/stores/page/P2" } },
          { headline: "白いケース", products: { productId: "B0TEST0003", productIdType: "ASIN" }, landingPage: { landingPageType: "STORE", landingPageUrl: "https://www.amazon.co.jp/stores/page/P3" } },
        ],
      },
    });
  });
});

describe("複数の出品（SKU）", () => {
  it("出品の並び：重なりは1つに、1〜50個", async () => {
    const { parseListingIds, parseDraftForm } = await import("./create-calc");
    expect(parseListingIds(["3", "5", "3"])).toEqual([3, 5]);
    expect(parseListingIds([])).toBeNull();
    expect(parseListingIds(["x"])).toBeNull();
    expect(parseListingIds(Array.from({ length: 50 }, (_, i) => String(i + 1)))).toHaveLength(50);
    expect(parseListingIds(Array.from({ length: 301 }, (_, i) => String(i + 1)))).toBeNull();
    expect(parseListingIds(Array.from({ length: 300 }, (_, i) => String(i + 1)))).toHaveLength(300);
    expect(adChunks(Array.from({ length: 120 }, (_, i) => i)).map((c) => [c.length, c[0]])).toEqual([[50, 0], [50, 50], [20, 100]]);
    expect(adChunks([])).toEqual([]);
    expect(parseDraftForm({ targeting: "auto", name: "n", listingId: "3", listingIds: ["3", "7"], dailyBudget: "1000", defaultBid: "40", keywords: "" })).toMatchObject({
      ok: true, value: { listingId: 3, listingIds: [3, 7] },
    });
  });
  it("広告は SKU ごと。返事は index ごとの ID。おすすめキーワードは ASIN をまとめて頼む", async () => {
    const { createAdBody, createdAds, keywordRecRequest, sdProductAdBody } = await import("./create-calc");
    expect(createAdBody("9", ["A-1", "B-2"]).ads.map((a) => a.creative.productCreative.productCreativeSettings.advertisedProduct.productId)).toEqual(["A-1", "B-2"]);
    const r = createdAds({ success: [{ index: 1, ad: { adId: "77" } }], error: [{ index: 0, errors: [{ message: "bad" }] }] });
    expect([...r.ids]).toEqual([[1, "77"]]);
    expect(r.error).toBe("bad");
    expect(keywordRecRequest(["B0A", "B0B", "B0A"]).asins).toEqual(["B0A", "B0B"]);
    expect(sdProductAdBody("1", "2", ["A-1", "B-2"])).toHaveLength(2);
  });
});

describe("SP の商品ターゲティング（決め方）", () => {
  it("狙う先の欄を読む：ASIN（その商品だけ・広げる）・カテゴリ・入札・どこから来たか", async () => {
    const { parseSpTargetLines } = await import("./create-calc");
    expect(parseSpTargetLines("b0zzcomp01, [競合] 他社の RTX5060\nB0ZZCOMP02, 広げる, 40\nカテゴリ:2151981051, [おすすめ] デスクトップ")).toEqual({
      ok: true,
      targets: [
        { type: "asin", id: "B0ZZCOMP01", matchType: "PRODUCT_EXACT", label: "他社の RTX5060", source: "competitor", bid: null },
        { type: "asin", id: "B0ZZCOMP02", matchType: "PRODUCT_SIMILAR", label: "", source: "manual", bid: 40 },
        { type: "category", id: "2151981051", label: "デスクトップ", source: "amazon", bid: null },
      ],
    });
    expect(parseSpTargetLines("X123")).toMatchObject({ ok: false, message: expect.stringContaining("1行目") });
    expect(parseSpTargetLines("カテゴリ:1, 広げる")).toMatchObject({ ok: false });
    expect(parseSpTargetLines("B0ZZCOMP01, 1")).toMatchObject({ ok: false, message: expect.stringContaining("入札") });
    expect(parseSpTargetLines("B0ZZCOMP01\nB0ZZCOMP01")).toMatchObject({ ok: false, message: expect.stringContaining("重なって") });
    // 同じ ASIN でも、その商品だけ・広げるは別の狙う先
    expect(parseSpTargetLines("B0ZZCOMP01\nB0ZZCOMP01, 広げる")).toMatchObject({ ok: true });
  });

  it("候補から入れる1行は、読み直すと同じ狙う先になる", async () => {
    const { parseSpTargetLines, spTargetLine } = await import("./create-calc");
    const ts = [
      { type: "asin" as const, id: "B0ZZOWN001", matchType: "PRODUCT_SIMILAR" as const, label: "ZB-1, RTX 5070", source: "own" as const, bid: 60 },
      { type: "category" as const, id: "99", label: "ゲーミングPC", source: "amazon" as const, bid: null },
    ];
    const back = parseSpTargetLines(ts.map(spTargetLine).join("\n"));
    expect(back).toEqual({ ok: true, targets: [{ ...ts[0], label: "ZB-1 RTX 5070" }, ts[1]] });
  });

  it("下書きの形：商品ターゲティングは狙う先が要る。オートでは狙う先を読まない", async () => {
    const { parseDraftForm } = await import("./create-calc");
    const base = { name: "n", listingId: "3", listingIds: ["3"], dailyBudget: "1000", defaultBid: "40", keywords: "" };
    expect(parseDraftForm({ ...base, targeting: "product", targets: "" })).toMatchObject({ ok: false, message: expect.stringContaining("狙う ASIN") });
    expect(parseDraftForm({ ...base, targeting: "product", targets: "B0ZZCOMP01" })).toMatchObject({ ok: true, value: { targeting: "product", spTargets: [{ id: "B0ZZCOMP01" }] } });
    const auto = parseDraftForm({ ...base, targeting: "auto", targets: "B0ZZCOMP01" });
    expect(auto.ok && auto.value.spTargets).toBeUndefined();
  });

  it("おすすめの返事を読む：重なり・形のちがう ASIN を落とす。カテゴリは狙えないものを落とし、細かいものから", async () => {
    const { parseProductRecs, parseCategoryRecs, selfTargets, productRecRequest } = await import("./create-calc");
    expect(parseProductRecs({ recommendations: [{ recommendedAsin: "b0zzrec001", themes: ["t"] }, { recommendedAsin: "B0ZZREC001" }, { recommendedAsin: "123" }] })).toEqual([{ asin: "B0ZZREC001", theme: "t" }]);
    expect(parseProductRecs(null)).toEqual([]);
    expect(parseCategoryRecs({ categories: [{ id: 1, name: "a", path: "/a" }, { id: "2", name: "b", path: "/a/b" }, { id: "3", canBeTargeted: false, path: "/a/b/c" }] }).map((c) => c.id)).toEqual(["2", "1"]);
    expect(selfTargets([{ type: "asin", id: "B0ZZOWN001", matchType: "PRODUCT_EXACT", label: "", source: "own", bid: null }, { type: "category", id: "1", label: "", source: "amazon", bid: null }], ["b0zzown001"])).toEqual(["B0ZZOWN001"]);
    expect(productRecRequest(Array.from({ length: 30 }, (_, i) => `B0ZZ${String(i).padStart(6, "0")}`)).adAsins).toHaveLength(20);
  });
});


describe("カテゴリの絞り込み", () => {
  it("価格帯と評価を読み、書き戻し、Amazon に送る形にする", async () => {
    const { parseSpTargetLines, spTargetLine, spTargetKey, createProductTargetsBody } = await import("./create-calc");
    const line = "カテゴリ:123, 価格100000-250000, 評価4以上, 60, [おすすめ] デスクトップ";
    const r = parseSpTargetLines(`${line}\nカテゴリ:123, 価格-90000`);
    if (!r.ok) throw new Error(r.message);
    expect(r.targets[0]).toEqual({ type: "category", id: "123", label: "デスクトップ", source: "amazon", bid: 60, refine: { priceMin: 100000, priceMax: 250000, ratingMin: 4 } });
    expect(spTargetLine(r.targets[0])).toBe(line);
    expect(new Set(r.targets.map(spTargetKey)).size).toBe(2);
    expect(createProductTargetsBody("1", r.targets, 50).targets.map((t) => t.targetDetails)).toEqual([
      { productCategoryTarget: { productCategoryRefinement: { productCategoryRefinement: { productCategoryId: "123", productPriceGreaterThan: 100000, productPriceLessThan: 250000, productRatingGreaterThan: 4 } } } },
      { productCategoryTarget: { productCategoryRefinement: { productCategoryRefinement: { productCategoryId: "123", productPriceLessThan: 90000 } } } },
    ]);
  });

  it("おかしな値・ASIN への絞り込みは断る", async () => {
    const { parseSpTargetLines } = await import("./create-calc");
    for (const l of ["カテゴリ:1, 価格200-100", "カテゴリ:1, 価格-", "カテゴリ:1, 評価5以上", "B0ZZRIVAL1, 評価4以上"]) expect(parseSpTargetLines(l).ok).toBe(false);
  });
});

describe("手で足す広告グループ（追加設計書 6章）", () => {
  it("名前・出品（キャンペーンの出品の中から）・キーワードを確かめ、g1・g2… の順にする。空の欄は飛ばす", () => {
    const r = parseExtraGroupsForm(
      [
        { name: " RTX 5070 指名 ", keywords: "rtx5070 pc, 完全一致, 80\nrtx 5070 ゲーミングpc", listingIds: ["2"] },
        { name: "", keywords: "", listingIds: [] },
        { name: "RTX 5080 指名", keywords: "rtx5080 pc", listingIds: ["1", "2"] },
      ],
      [1, 2, 3],
    );
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.groups.map((g) => [g.key, g.name, g.listingIds, g.keywords.length])).toEqual([
      ["g1", "RTX 5070 指名", [2], 2],
      ["g2", "RTX 5080 指名", [1, 2], 1],
    ]);
    expect(r.groups[0].keywords[0]).toMatchObject({ keyword: "rtx5070 pc", matchType: "EXACT", bid: 80 });
  });
  it("キャンペーンにない出品・キーワードなし・名前の重なり・10個以上は止める", () => {
    expect(parseExtraGroupsForm([{ name: "a", keywords: "x", listingIds: ["9"] }], [1, 2])).toMatchObject({ ok: false, message: expect.stringContaining("出品") });
    expect(parseExtraGroupsForm([{ name: "a", keywords: "", listingIds: ["1"] }], [1])).toMatchObject({ ok: false, message: expect.stringContaining("キーワード") });
    expect(parseExtraGroupsForm([{ name: "a", keywords: "x", listingIds: ["1"] }, { name: "a", keywords: "y", listingIds: ["1"] }], [1])).toMatchObject({ ok: false, message: expect.stringContaining("重なって") });
    expect(parseExtraGroupsForm(Array.from({ length: 10 }, (_, i) => ({ name: `g${i}`, keywords: "x", listingIds: ["1"] })), [1])).toMatchObject({ ok: false });
  });
});

describe("セール専用のキャンペーンの終わる日時（追加設計書 7章）", () => {
  const now = new Date("2026-12-21T03:00:00Z"); // 日本時間 12:00
  it("画面の日時は日本時間。空なら終わりなし。1時間より先・92日以内", () => {
    expect(parseEndsAt("", now)).toEqual({ ok: true, endsAt: null });
    expect(parseEndsAt("2026-12-24T23:59", now)).toEqual({ ok: true, endsAt: new Date("2026-12-24T14:59:00Z") });
    expect(parseEndsAt("2026-12-21T12:30", now)).toMatchObject({ ok: false, message: expect.stringContaining("1時間") });
    expect(parseEndsAt("2027-04-01T00:00", now)).toMatchObject({ ok: false, message: expect.stringContaining("92日") });
    expect(parseEndsAt("12/24", now)).toMatchObject({ ok: false });
  });
  it("作るときは Amazon のキャンペーンの終了日時にする", () => {
    const b = createCampaignBody({ name: "テスト セール専用", targeting: "auto", dailyBudget: 1000, endsAt: new Date("2026-12-24T14:59:00Z") }, now);
    expect(b.campaigns[0]).toMatchObject({ startDateTime: "2026-12-21T03:00:00Z", endDateTime: "2026-12-24T14:59:00Z" });
    expect(createCampaignBody({ name: "x", targeting: "auto", dailyBudget: 1000 }, now).campaigns[0]).not.toHaveProperty("endDateTime");
  });
});
