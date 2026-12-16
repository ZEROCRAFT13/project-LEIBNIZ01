// 新しい広告の作成：下書き → 承認して作成（テスト用 DB。広告 API はまねる。名前・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { createFromDraft, discardDraft, listDrafts, saveDraft } from "@/lib/amazon-ads/create";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64") })!;
const calls: { path: string; body: { [k: string]: { [k: string]: unknown }[] } }[] = [];
let failAdGroupOnce = false;
let failSku = "";
let n = 95000;
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  const body = JSON.parse(String(init?.body));
  calls.push({ path: url.pathname, body });
  const id = () => String(++n);
  if (url.pathname === "/adsApi/v1/create/campaigns") return json({ success: [{ index: 0, campaign: { campaignId: id() } }], error: [] }, 207);
  if (url.pathname === "/adsApi/v1/create/adGroups") {
    if (failAdGroupOnce) {
      failAdGroupOnce = false;
      return json({ success: [], error: [{ index: 0, errors: [{ code: "INVALID_ARGUMENT", message: "テスト：広告グループの失敗" }] }] }, 207);
    }
    return json({ success: [{ index: 0, adGroup: { adGroupId: id() } }], error: [] }, 207);
  }
  if (url.pathname === "/adsApi/v1/create/ads") {
    const ads = body.ads as { creative: { productCreative?: { productCreativeSettings: { advertisedProduct: { productId: string } } } } }[];
    const sku = (i: number) => ads[i].creative.productCreative?.productCreativeSettings.advertisedProduct.productId;
    const bad = ads.map((_, i) => (sku(i) && sku(i) === failSku ? i : -1)).filter((i) => i >= 0);
    return json(
      {
        success: ads.map((_, i) => i).filter((i) => !bad.includes(i)).map((i) => ({ index: i, ad: { adId: id() } })),
        error: bad.map((i) => ({ index: i, errors: [{ message: "テスト：この SKU は広告できません" }] })),
      },
      207,
    );
  }
  if (url.pathname === "/adsApi/v1/create/targets") {
    const ts = body.targets as { targetDetails: { keywordTarget: { keyword: string } } }[];
    const bad = ts.map((t, i) => (t.targetDetails.keywordTarget.keyword === "だめな語" ? i : -1)).filter((i) => i >= 0);
    return json(
      {
        success: ts.map((_, i) => i).filter((i) => !bad.includes(i)).map((i) => ({ index: i, target: { targetId: id() } })),
        error: bad.map((i) => ({ index: i, errors: [{ message: "テスト：使えないキーワード" }] })),
      },
      207,
    );
  }
  // SD（従来の API）：配列で送り、配列で返る
  if (url.pathname.startsWith("/sd/")) {
    const res = url.pathname.split("/").pop();
    const key = { campaigns: "campaignId", adGroups: "adGroupId", productAds: "adId", targets: "targetId" }[res as string]!;
    const rows = body as unknown as { expression?: { value?: string }[] }[];
    return json(rows.map((r) => (r.expression?.[0]?.value === "B0BADBAD01" ? { code: "INVALID_ARGUMENT", description: "テスト：使えない ASIN" } : { code: "SUCCESS", [key]: Number(id()) })));
  }
  return json({}, 404);
}) as unknown as typeof fetch;

let owner = 0;
let listing = 0;
beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  listing = (await query<{ id: number }>("SELECT l.id::int AS id FROM core.amazon_listings l WHERE l.seller_sku = 'ZB-G5060-R5-FBA'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
});
afterAll(async () => {
  await getPool().end();
});

describe("新しい広告の作成", () => {
  it("オート：下書きを保存しただけでは何も作らない。承認するとキャンペーン → 広告グループ → 広告（出品 SKU）の順に作る", async () => {
    const d = await saveDraft(owner, { targeting: "auto", name: "テスト オート", listingId: listing, dailyBudget: 1000, defaultBid: 45, keywords: [] });
    expect(d.ok).toBe(true);
    expect(calls).toEqual([]);
    const id = (d as { id: number }).id;
    expect(await createFromDraft(owner, id, config, fake)).toMatchObject({ ok: true });
    expect(calls.map((c) => c.path)).toEqual(["/adsApi/v1/create/campaigns", "/adsApi/v1/create/adGroups", "/adsApi/v1/create/ads"]);
    expect(calls[0].body.campaigns[0]).toMatchObject({ name: "テスト オート", autoCreationSettings: { autoCreateTargets: true } });
    expect(calls[2].body.ads[0]).toMatchObject({ creative: { productCreative: { productCreativeSettings: { advertisedProduct: { productId: "ZB-G5060-R5-FBA", productIdType: "SKU" } } } } });
    const [row] = await query<{ status: string; campaign_id: string }>(`SELECT status, campaign_id FROM core.ad_campaign_drafts WHERE id = $1`, [id]);
    expect(row.status).toBe("created");
    expect(await query(`SELECT name, targeting, daily_budget::int FROM core.ad_campaigns WHERE campaign_id = $1`, [row.campaign_id])).toEqual([
      { name: "テスト オート", targeting: "auto", daily_budget: 1000 },
    ]);
    expect(await createFromDraft(owner, id, config, fake)).toMatchObject({ ok: false });
  });

  it("マニュアル：途中で失敗したら作れたところまで残し、やり直しは続きから（キャンペーン・作れたキーワードを二重に作らない）", async () => {
    calls.length = 0;
    const d = (await saveDraft(owner, {
      targeting: "manual", name: "テスト マニュアル", listingId: listing, dailyBudget: 2000, defaultBid: 50,
      keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", bid: 60 }, { keyword: "だめな語", matchType: "BROAD", bid: null }],
    })) as { id: number };
    failAdGroupOnce = true;
    expect(await createFromDraft(owner, d.id, config, fake)).toMatchObject({ ok: false, message: expect.stringContaining("広告グループの失敗") });
    let open = (await listDrafts()).open.find((x) => x.id === d.id)!;
    expect(open).toMatchObject({ status: "failed" });
    expect(open.campaignId).not.toBeNull();

    // やり直し：広告グループから。キーワードは1つ失敗
    expect((await createFromDraft(owner, d.id, config, fake)).ok).toBe(false);
    open = (await listDrafts()).open.find((x) => x.id === d.id)!;
    expect(open.keywordsDone).toEqual(["EXACT:ゲーミングpc"]);
    expect(open.error).toContain("使えないキーワード");
    // 途中まで作ったものは破棄できない（セラーセントラルで止める）
    expect(await discardDraft(owner, d.id)).toMatchObject({ ok: false });

    expect(calls.map((c) => c.path)).toEqual([
      "/adsApi/v1/create/campaigns",
      "/adsApi/v1/create/adGroups",
      "/adsApi/v1/create/adGroups",
      "/adsApi/v1/create/ads",
      "/adsApi/v1/create/targets",
    ]);
    expect(calls[4].body.targets.map((t) => t.bid)).toEqual([{ bid: 60 }, { bid: 50 }]);
  });

  it("下書きは破棄できる。破棄・作成したものは書き換えられない", async () => {
    const d = (await saveDraft(owner, { targeting: "auto", name: "テスト 破棄", listingId: listing, dailyBudget: 500, defaultBid: 30, keywords: [] })) as { id: number };
    expect(await discardDraft(owner, d.id)).toMatchObject({ ok: true });
    await expect(getPool().query(`UPDATE core.ad_campaign_drafts SET status = 'draft', decided_by = NULL, decided_at = NULL WHERE id = $1`, [d.id])).rejects.toThrow(/変えられません/);
    expect(await saveDraft(owner, { targeting: "auto", name: "x", listingId: 999999, dailyBudget: 500, defaultBid: 30, keywords: [] })).toMatchObject({ ok: false });
  });
});

describe("おすすめキーワード（読むだけ）", () => {
  it("機種の ASIN で頼み、一致の種類ごとの入札と一緒に返す", async () => {
    const { recommendKeywords } = await import("@/lib/amazon-ads/create");
    let sent: { path: string; headers: Record<string, string>; body: unknown } | null = null;
    const recFake = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === "api.amazon.co.jp") return new Response(JSON.stringify({ access_token: "Atza|test" }));
      sent = { path: url.pathname, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) };
      return new Response(JSON.stringify({ keywordTargetList: [{ keyword: "ゲーミングpc", bidInfo: [{ matchType: "EXACT", bid: 60 }] }] }));
    }) as unknown as typeof fetch;
    expect(await recommendKeywords(owner, listing, config, recFake)).toEqual({ ok: true, keywords: [{ keyword: "ゲーミングpc", bids: { EXACT: 60 } }] });
    expect(sent!.path).toBe("/sp/targets/keywords/recommendations");
    expect(sent!.headers["Content-Type"]).toBe("application/vnd.spkeywordsrecommendation.v5+json");
    expect(sent!.body).toMatchObject({ asins: ["B0ZBDUMMY1"] });
    expect(await recommendKeywords(owner, 999999, config, recFake)).toMatchObject({ ok: false });
  });
});

describe("SD の作成", () => {
  it("キャンペーン（狙い方・開始日）→ 広告グループ → 広告（出品 SKU）→ ターゲット。失敗したターゲットだけやり直す", async () => {
    const { saveSdDraft } = await import("@/lib/amazon-ads/create");
    calls.length = 0;
    const d = (await saveSdDraft(owner, {
      name: "テスト SD 商品", listingId: listing, dailyBudget: 1500, defaultBid: 40, tactic: "T00020",
      targets: [{ kind: "similar_product" }, { kind: "asin", value: "B0BADBAD01" }],
    })) as { id: number };
    const r = await createFromDraft(owner, d.id, config, fake, new Date("2026-12-16T03:00:00Z"));
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("使えない ASIN") });
    expect(calls.map((c) => c.path)).toEqual(["/sd/campaigns", "/sd/adGroups", "/sd/productAds", "/sd/targets"]);
    expect(calls[0].body).toEqual([{ name: "テスト SD 商品", tactic: "T00020", startDate: "20261216", state: "enabled", budget: 1500, budgetType: "daily", costType: "cpc" }]);
    expect(calls[2].body).toMatchObject([{ sku: "ZB-G5060-R5-FBA" }]);
    const open = (await listDrafts()).open.find((x) => x.id === d.id)!;
    expect(open).toMatchObject({ status: "failed", tactic: "T00020", targetsDone: ["similar_product"] });
    const [camp] = await query<{ ad_product: string; cost_type: string }>(`SELECT ad_product, cost_type FROM core.ad_campaigns WHERE campaign_id = $1`, [open.campaignId]);
    expect(camp).toEqual({ ad_product: "sd", cost_type: "cpc" });
    // やり直しはターゲットの失敗した分だけ（まだ失敗する）
    calls.length = 0;
    await createFromDraft(owner, d.id, config, fake);
    expect(calls.map((c) => [c.path, (c.body as unknown as unknown[]).length])).toEqual([["/sd/targets", 1]]);
  });
});

describe("SB（動画）の作成", () => {
  it("キャンペーン（ブランド）→ 広告グループ → 動画の広告（ASIN）→ キーワード。失敗したら続きから", async () => {
    const { saveSbDraft } = await import("@/lib/amazon-ads/create");
    calls.length = 0;
    const d = (await saveSbDraft(owner, {
      format: "video", name: "テスト SB動画", listingId: listing, dailyBudget: 2000, defaultBid: 60,
      keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", bid: null }, { keyword: "だめな語", matchType: "BROAD", bid: 70 }],
      brandEntityId: "ENTITY1TEST", brandName: "テストブランド", video: { assetId: "amzn1.assetlibrary.asset1.v111", version: "version_v1" },
      logo: null, headline: null, landingUrl: null, landingType: null, asins: [], cards: [],
    })) as { id: number };
    expect(calls).toHaveLength(0); // 保存しただけでは何も作らない
    const r = await createFromDraft(owner, d.id, config, fake, new Date("2026-12-16T03:00:00Z"));
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("使えないキーワード") });
    expect(calls.map((c) => c.path)).toEqual(["/adsApi/v1/create/campaigns", "/adsApi/v1/create/adGroups", "/adsApi/v1/create/ads", "/adsApi/v1/create/targets"]);
    expect(calls[0].body.campaigns[0]).toMatchObject({ adProduct: "SPONSORED_BRANDS", brandId: "ENTITY1TEST", costType: "CPC" });
    expect(calls[2].body.ads[0]).toMatchObject({
      adProduct: "SPONSORED_BRANDS",
      creative: { componentCreative: { productVideoSettings: { products: [{ productId: "B0ZBDUMMY1", productIdType: "ASIN" }], landingPage: { landingPageType: "DETAIL_PAGE" } } } },
    });
    expect(calls[3].body.targets.map((t) => t.adProduct)).toEqual(["SPONSORED_BRANDS", "SPONSORED_BRANDS"]);
    const open = (await listDrafts()).open.find((x) => x.id === d.id)!;
    expect(open).toMatchObject({ status: "failed", adProduct: "sb", sbFormat: "video", brandName: "テストブランド", keywordsDone: ["EXACT:ゲーミングpc"] });
    const [camp] = await query<{ ad_product: string }>(`SELECT ad_product FROM core.ad_campaigns WHERE campaign_id = $1`, [open.campaignId]);
    expect(camp).toEqual({ ad_product: "sb" });
    calls.length = 0;
    await createFromDraft(owner, d.id, config, fake);
    expect(calls.map((c) => [c.path, c.body.targets?.length])).toEqual([["/adsApi/v1/create/targets", 1]]);
  });
  it("ブランド・動画・ロゴを読む（読むだけ。GET /brands と素材の検索）", async () => {
    const { loadSbAssets } = await import("@/lib/amazon-ads/create");
    const seen: string[] = [];
    const f = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
      if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
      seen.push(`${init?.method} ${url.pathname}`);
      if (url.pathname === "/brands") return json([{ brandId: "9", brandEntityId: "ENTITY1TEST", brandRegistryName: "テストブランド" }]);
      const body = JSON.parse(String(init?.body));
      const video = body.filterCriteria.valueFilters[0].values[0] === "VIDEO";
      return json({ assetList: [{ assetId: video ? "amzn1.assetlibrary.asset1.v111" : "amzn1.assetlibrary.asset1.l222", version: "version_v1", name: video ? "動画" : "ロゴ", status: "ACTIVE" }] });
    }) as unknown as typeof fetch;
    const r = await loadSbAssets(owner, config, f);
    expect(r).toMatchObject({
      ok: true,
      brands: [{ entityId: "ENTITY1TEST", name: "テストブランド" }],
      videos: [{ assetId: "amzn1.assetlibrary.asset1.v111", name: "動画" }],
      logos: [{ assetId: "amzn1.assetlibrary.asset1.l222", name: "ロゴ" }],
    });
    expect(seen.sort()).toEqual(["GET /brands", "POST /assets/search", "POST /assets/search"]);
    expect(await loadSbAssets(owner, null, f)).toMatchObject({ ok: false });
  });
});

describe("SB コレクションの作成", () => {
  it("動画なしで、コレクションの広告（選んだ ASIN）を作る", async () => {
    const { saveSbDraft } = await import("@/lib/amazon-ads/create");
    calls.length = 0;
    const d = (await saveSbDraft(owner, {
      format: "collection_manual", name: "テスト SBコレクション", listingId: listing, dailyBudget: 2000, defaultBid: 60,
      keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", bid: null }],
      brandEntityId: "ENTITY1TEST", brandName: "テストブランド", video: null, logo: null, headline: null,
      landingUrl: null, landingType: "ASIN_LIST", asins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"], cards: [],
    })) as { id: number };
    const r = await createFromDraft(owner, d.id, config, fake, new Date("2026-12-16T03:00:00Z"));
    expect(r).toMatchObject({ ok: true });
    expect(calls[2].body.ads[0]).toMatchObject({
      creative: { componentCreative: { manualCollectionSettings: { sharedSettings: { brand: "テストブランド" }, landingPage: { landingPageType: "ASIN_LIST" } } } },
    });
    const done = (await listDrafts()).recent.find((x) => x.id === d.id)!;
    expect(done).toMatchObject({ status: "created", sbFormat: "collection_manual", sbAsins: ["B0TEST0001", "B0TEST0002", "B0TEST0003"], landingType: "ASIN_LIST" });
  });
});

describe("1つのキャンペーンに複数の出品（SKU）", () => {
  it("SP：選んだ出品ごとに広告を作る。失敗した SKU だけやり直す", async () => {
    const listing2 = (await query<{ id: number }>("SELECT l.id::int AS id FROM core.amazon_listings l WHERE l.seller_sku = 'ZB-G5070-R7-FBA'"))[0].id;
    calls.length = 0;
    const d = (await saveDraft(owner, { targeting: "auto", name: "テスト 複数SKU オート", listingId: listing, listingIds: [listing, listing2], dailyBudget: 2000, defaultBid: 40, keywords: [] })) as { id: number };
    failSku = "ZB-G5070-R7-FBA";
    const r = await createFromDraft(owner, d.id, config, fake, new Date("2026-12-16T03:00:00Z"));
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("この SKU は広告できません") });
    const ads = calls.find((c) => c.path === "/adsApi/v1/create/ads")!;
    expect(ads.body.ads).toHaveLength(2);
    let open = (await listDrafts()).open.find((x) => x.id === d.id)!;
    expect(open.listings.map((l) => [l.sellerSku, l.adId !== null])).toEqual([["ZB-G5060-R5-FBA", true], ["ZB-G5070-R7-FBA", false]]);
    // やり直しは、失敗した SKU だけ
    failSku = "";
    calls.length = 0;
    expect(await createFromDraft(owner, d.id, config, fake)).toMatchObject({ ok: true });
    expect(calls.map((c) => c.path)).toEqual(["/adsApi/v1/create/ads"]);
    expect(calls[0].body.ads).toHaveLength(1);
    const done = (await listDrafts()).recent.find((x) => x.id === d.id)!;
    expect(done.listings.every((l) => l.adId !== null)).toBe(true);
    open = done;
  });
  it("使っていない・ない出品が入っていたら保存しない", async () => {
    expect(await saveDraft(owner, { targeting: "auto", name: "x", listingId: listing, listingIds: [listing, 999999], dailyBudget: 1000, defaultBid: 40, keywords: [] })).toMatchObject({ ok: false });
  });
});
