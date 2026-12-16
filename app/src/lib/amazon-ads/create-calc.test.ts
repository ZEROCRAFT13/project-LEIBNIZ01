// 新しい広告の作成：入力の確かめ方と、Ads API v1 に送る中身（作ったダミーの値）
import { describe, expect, it } from "vitest";
import {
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
      value: { targeting: "manual", name: "テスト キャンペーン", listingId: 3, dailyBudget: 1000, defaultBid: 50, keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", bid: null }] },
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
