// 新しい広告の作成：下書き → 承認して作成（テスト用 DB。広告 API はまねる。名前・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { saveSpDrafts, createFromDraft, discardDraft, listAdListings, listDrafts, saveDraft } from "@/lib/amazon-ads/create";
import { listMainCampaigns, markCampaignMain, markListingsMain, setSkuRole } from "@/lib/amazon-ads/policy";
import { getPool, query, withActor } from "@/lib/db";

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
    const ts = body.targets as { targetDetails: { keywordTarget?: { keyword: string }; productTarget?: { product: { productId: string } } } }[];
    const bad = ts
      .map((t, i) => (t.targetDetails.keywordTarget?.keyword === "だめな語" || t.targetDetails.productTarget?.product.productId === "B0BADBAD01" ? i : -1))
      .filter((i) => i >= 0);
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

describe("広告できる出品の一覧", () => {
  it("出品台帳のシリーズが付く（ASIN で合うもの）。台帳にない出品は null", async () => {
    const find = async () => (await listAdListings()).find((l) => l.id === listing)!;
    expect(await find()).toMatchObject({ sellerSku: "ZB-G5060-R5-FBA", kind: "pc", seriesName: null });
    const before = (await listAdListings()).length;
    await withActor({ kind: "user", userId: owner }, async (c) => {
      const { asin } = await find();
      const r = await c.query<{ id: number }>("INSERT INTO core.listing_series (key, name) VALUES ('pick-test', 'テスト シリーズ') RETURNING id");
      // 同じ ASIN の構成が2つあっても、出品は1行のまま
      for (const k of ["a", "b"]) await c.query("INSERT INTO core.listing_children (series_id, key, asin) VALUES ($1, $2, $3)", [r.rows[0].id, k, asin]);
    });
    expect((await find()).seriesName).toBe("テスト シリーズ");
    expect(await listAdListings()).toHaveLength(before);
    await withActor({ kind: "user", userId: owner }, (c) => c.query("DELETE FROM core.listing_series WHERE key = 'pick-test'"));
  });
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

  it("広告グループを複数：主力のあとに、追加の広告グループごとに 広告グループ → 広告 → キーワード を作る（1日の予算はキャンペーンで共有）", async () => {
    calls.length = 0;
    const r = await saveSpDrafts(owner, [{
      targeting: "manual", name: "テスト 複数グループ", listingId: listing, listingIds: [listing], dailyBudget: 2000, defaultBid: 50,
      keywords: [{ keyword: "ゲーミングpc 白", matchType: "EXACT", bid: null }],
      extraGroups: [{ key: "gpu1", name: "テスト 複数グループ RTX 5060", listingIds: [listing], keywords: [{ keyword: "RTX 5060 ゲーミングPC", matchType: "EXACT", bid: null }] }],
    }]);
    if (!r.ok) throw new Error(r.message);
    expect(await createFromDraft(owner, r.ids[0], config, fake)).toMatchObject({ ok: true });
    expect(calls.map((c) => c.path)).toEqual([
      "/adsApi/v1/create/campaigns",
      "/adsApi/v1/create/adGroups",
      "/adsApi/v1/create/ads",
      "/adsApi/v1/create/targets",
      "/adsApi/v1/create/adGroups",
      "/adsApi/v1/create/ads",
      "/adsApi/v1/create/targets",
    ]);
    expect((calls[4].body as unknown as { adGroups: { name: string }[] }).adGroups[0].name).toBe("テスト 複数グループ RTX 5060");
    expect((calls[6].body as unknown as { targets: { targetDetails: { keywordTarget: { keyword: string } } }[] }).targets[0].targetDetails.keywordTarget.keyword).toBe("RTX 5060 ゲーミングPC");
    const d = (await listDrafts()).recent.find((x) => x.id === r.ids[0])!;
    expect(d.extraGroups).toHaveLength(1);
  });

  it("広告グループを分けた下書きでは、主力の機種があれば最初の広告グループは主力だけ。決めた役割は上書きしない", async () => {
    const add = async (code: string) => {
      const [k] = await query<{ id: number }>("INSERT INTO core.skus (code, name, active, kind, amazon_fulfillment) VALUES ($1, $1, true, 'pc', 'fba') RETURNING id::int AS id", [code]);
      const [l] = await query<{ id: number }>("INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', $2, $3) RETURNING id::int AS id", [k.id, code, `B0${code.replace("-", "")}`]);
      return { sku: k.id, listing: l.id };
    };
    const [a, b, c] = [await add("ROLE-AAAA"), await add("ROLE-BBBB"), await add("ROLE-CCCC")];
    await setSkuRole(owner, c.sku, "spec_only", "決めたもの");
    await setSkuRole(owner, a.sku, "normal", "メモ");
    expect(await markListingsMain(owner, [a.listing, c.listing])).toBe(1);
    const roles = await query(`SELECT sku_id::int AS sku, role, note FROM core.ad_sku_roles WHERE sku_id = ANY($1::bigint[]) ORDER BY sku_id`, [[a.sku, b.sku, c.sku]]);
    expect(roles).toEqual([{ sku: a.sku, role: "main", note: "メモ" }, { sku: c.sku, role: "spec_only", note: "決めたもの" }]);

    calls.length = 0;
    const ids = [a.listing, b.listing, c.listing];
    const r = await saveSpDrafts(owner, [{
      targeting: "manual", name: "テスト 主力グループ", listingId: a.listing, listingIds: ids, dailyBudget: 100, defaultBid: 50,
      keywords: [{ keyword: "ゲーミングpc 主力", matchType: "EXACT", bid: null }],
      extraGroups: [{ key: "g1", name: "テスト 指名", listingIds: ids, keywords: [{ keyword: "RTX 5060 PC", matchType: "EXACT", bid: null }] }],
    }]);
    if (!r.ok) throw new Error(r.message);
    expect(await createFromDraft(owner, r.ids[0], config, fake)).toMatchObject({ ok: true });
    const ads = calls.filter((x) => x.path.endsWith("/ads")).map((x) => (x.body.ads as unknown as { creative: { productCreative: { productCreativeSettings: { advertisedProduct: { productId: string } } } } }[]).map((y) => y.creative.productCreative.productCreativeSettings.advertisedProduct.productId));
    expect(ads).toEqual([["ROLE-AAAA"], ["ROLE-AAAA", "ROLE-BBBB", "ROLE-CCCC"]]);

    // もう作った「主力」のキャンペーン：ふつうの機種だけを、まとめて主力にする
    const campaign = (await query<{ id: string }>("SELECT campaign_id AS id FROM core.ad_campaign_drafts WHERE id = $1", [r.ids[0]]))[0].id;
    expect((await listMainCampaigns()).find((x) => x.campaignId === campaign)).toMatchObject({ skuIds: [b.sku] });
    expect(await markCampaignMain(owner, campaign)).toMatchObject({ ok: true, message: "1機種を「主力」にしました。" });
    expect(await markCampaignMain(owner, campaign)).toMatchObject({ ok: false });
  });

  it("PC と小物（部品の出品）は1つの広告に混ぜられない（追加設計書 14章）", async () => {
    const parts = (await query<{ id: number }>(`SELECT l.id::int AS id FROM core.amazon_listings l JOIN core.skus k ON k.id = l.sku_id WHERE k.kind = 'parts' AND l.active ORDER BY l.id LIMIT 1`))[0];
    if (!parts) return; // 種データに小物の出品がなければ確かめない
    const r = await saveSpDrafts(owner, [{ targeting: "auto", name: "テスト 混ぜる", listingId: listing, listingIds: [listing, parts.id], dailyBudget: 1000, defaultBid: 30, keywords: [] }]);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("混ぜられません") });
  });

  it("SD も、PC と小物は1つの広告に混ぜられない。小物だけなら保存できる", async () => {
    const { saveSdDraft } = await import("@/lib/amazon-ads/create");
    const parts = await withActor({ kind: "user", userId: owner }, async (c) => {
      const k = (await c.query<{ id: number }>("INSERT INTO core.skus (code, name, kind) VALUES ('ZB-T-SDPARTS', 'テスト SD 小物', 'parts') RETURNING id::int AS id")).rows[0].id;
      return (await c.query<{ id: number }>("INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', 'ZB-T-SDPARTS', 'B0TESTSDP1') RETURNING id::int AS id", [k])).rows[0].id;
    });
    const d = { name: "テスト SD 混ぜる", dailyBudget: 500, defaultBid: 40, tactic: "T00020" as const, targets: [{ kind: "similar_product" as const }] };
    expect(await saveSdDraft(owner, { ...d, listingId: listing, listingIds: [listing, parts] })).toMatchObject({ ok: false, message: expect.stringContaining("混ぜられません") });
    expect(await query("SELECT 1 FROM core.ad_campaign_drafts WHERE name = 'テスト SD 混ぜる'")).toEqual([]);
    expect(await saveSdDraft(owner, { ...d, listingId: parts })).toMatchObject({ ok: true });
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
  it("300件：50件ずつ分けて送る。1件断られても残りは作り、やり直しは作れなかった分だけ（足した広告グループも）", async () => {
    const ids = await withActor({ kind: "system" }, async (c) => {
      await c.query(`INSERT INTO core.skus (code, name, active, kind, amazon_fulfillment) SELECT 'ZB-T-MANY' || n, 'テスト 300件', true, 'pc', 'fba' FROM generate_series(1, 300) n`);
      return (await c.query<{ id: number }>(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin)
        SELECT id, 'fba', code, 'B0MA' || lpad(substr(code, 10), 6, '0') FROM core.skus WHERE code LIKE 'ZB-T-MANY%' ORDER BY id RETURNING id::int AS id`)).rows.map((r) => r.id);
    });
    const d = (await saveDraft(owner, {
      targeting: "manual", name: "テスト 300件", listingId: ids[0], listingIds: ids, dailyBudget: 100, defaultBid: 40,
      keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", bid: null }],
      extraGroups: [{ key: "g1", name: "テスト 300件 足す", listingIds: ids.slice(0, 60), keywords: [{ keyword: "rtx 5060", matchType: "EXACT", bid: null }] }],
    })) as { id: number };
    const sizes = () => calls.filter((c) => c.path === "/adsApi/v1/create/ads").map((c) => c.body.ads.length);
    failSku = "ZB-T-MANY5";
    calls.length = 0;
    expect(await createFromDraft(owner, d.id, config, fake)).toMatchObject({ ok: false, message: expect.stringContaining("広告（1件）") });
    expect(sizes()).toEqual([50, 50, 50, 50, 50, 50]);
    // 続きから：主力の1件のあと、足した広告グループで同じ SKU が断られる。次は、その1件だけ
    let seen = 0;
    const failSecond = (async (u: string | URL, init?: RequestInit) => {
      if (String(u).endsWith("/create/ads")) failSku = ++seen === 1 ? "" : "ZB-T-MANY5";
      return fake(u, init);
    }) as unknown as typeof fetch;
    calls.length = 0;
    expect(await createFromDraft(owner, d.id, config, failSecond)).toMatchObject({ ok: false, message: expect.stringContaining("足す」の広告（1件）") });
    expect(sizes()).toEqual([1, 50, 10]);
    failSku = "";
    calls.length = 0;
    expect(await createFromDraft(owner, d.id, config, fake)).toMatchObject({ ok: true });
    expect(sizes()).toEqual([1]);
    expect((await listDrafts()).recent.find((x) => x.id === d.id)!.listings.filter((l) => l.adId !== null)).toHaveLength(300);
  });
  it("使っていない・ない出品が入っていたら保存しない", async () => {
    expect(await saveDraft(owner, { targeting: "auto", name: "x", listingId: listing, listingIds: [listing, 999999], dailyBudget: 1000, defaultBid: 40, keywords: [] })).toMatchObject({ ok: false });
  });
});

describe("SP の商品ターゲティング", () => {
  it("キャンペーン（マニュアル）→ 広告グループ → 広告 → 狙う先（ASIN・カテゴリ）。失敗した狙う先だけやり直す", async () => {
    calls.length = 0;
    const d = (await saveDraft(owner, {
      targeting: "product", name: "テスト 商品", listingId: listing, dailyBudget: 800, defaultBid: 35, keywords: [],
      spTargets: [
        { type: "category", id: "2151981051", label: "デスクトップ", source: "amazon", bid: null },
        { type: "asin", id: "B0ZZCOMP01", matchType: "PRODUCT_EXACT", label: "", source: "competitor", bid: 50 },
        { type: "asin", id: "B0BADBAD01", matchType: "PRODUCT_SIMILAR", label: "", source: "manual", bid: null },
      ],
    })) as { id: number };
    expect(d.id).toBeGreaterThan(0);
    const r = await createFromDraft(owner, d.id, config, fake);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("狙う先（1件）") });
    expect(calls[0].body.campaigns[0]).toMatchObject({ name: "テスト 商品", autoCreationSettings: { autoCreateTargets: false } });
    const t = calls.find((c) => c.path === "/adsApi/v1/create/targets")!.body.targets;
    expect(t[0]).toMatchObject({
      targetType: "PRODUCT_CATEGORY",
      bid: { bid: 35 },
      targetDetails: { productCategoryTarget: { productCategoryRefinement: { productCategoryRefinement: { productCategoryId: "2151981051" } } } },
    });
    expect(t[1]).toMatchObject({ targetType: "PRODUCT", bid: { bid: 50 }, targetDetails: { productTarget: { matchType: "PRODUCT_EXACT", product: { productId: "B0ZZCOMP01" }, productIdType: "ASIN" } } });
    let open = (await listDrafts()).open.find((x) => x.id === d.id)!;
    expect(open.targetsDone).toEqual(["category:2151981051", "asin:PRODUCT_EXACT:B0ZZCOMP01"]);
    expect(open.spTargets).toHaveLength(3);
    // 写しのキャンペーンはマニュアル
    const [c] = await query<{ targeting: string }>(`SELECT targeting FROM core.ad_campaigns WHERE campaign_id = $1`, [open.campaignId]);
    expect(c.targeting).toBe("manual");
    // やり直し：失敗した狙う先だけ（ASIN を直せないので、また失敗する）
    calls.length = 0;
    expect((await createFromDraft(owner, d.id, config, fake)).ok).toBe(false);
    expect(calls.map((x) => x.path)).toEqual(["/adsApi/v1/create/targets"]);
    expect(calls[0].body.targets).toHaveLength(1);
    open = (await listDrafts()).open.find((x) => x.id === d.id)!;
    expect(open.targetsDone).toHaveLength(2);
  });

  it("広告する商品が1つだけなら、その商品そのものは狙えない", async () => {
    const [l] = await query<{ asin: string }>(`SELECT asin FROM core.amazon_listings WHERE id = $1`, [listing]);
    const r = await saveDraft(owner, {
      targeting: "product", name: "x", listingId: listing, dailyBudget: 800, defaultBid: 35, keywords: [],
      spTargets: [{ type: "asin", id: l.asin.toUpperCase(), matchType: "PRODUCT_EXACT", label: "", source: "own", bid: null }],
    });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("その商品そのものは狙えません") });
  });

  it("狙う先の候補：Amazon のおすすめ（商品・カテゴリ）と自社のほかの機種（同じ種類）。読むだけ", async () => {
    const { recommendProductTargets } = await import("@/lib/amazon-ads/create");
    const sent: { path: string; headers: Record<string, string>; body: unknown }[] = [];
    const [l] = await query<{ asin: string }>(`SELECT asin FROM core.amazon_listings WHERE id = $1`, [listing]);
    const recFake = (async (input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.hostname === "api.amazon.co.jp") return new Response(JSON.stringify({ access_token: "Atza|test" }));
      sent.push({ path: url.pathname, headers: init?.headers as Record<string, string>, body: JSON.parse(String(init?.body)) });
      if (url.pathname === "/sp/targets/products/recommendations")
        return new Response(JSON.stringify({ recommendations: [{ recommendedAsin: "B0ZZREC001", themes: ["Similar items"] }, { recommendedAsin: l.asin, themes: [] }] }));
      return new Response(JSON.stringify({ categories: [{ id: "1", name: "パソコン", path: "/パソコン", canBeTargeted: true }, { id: "2", name: "デスクトップ", path: "/パソコン/デスクトップ", canBeTargeted: true }, { id: "3", name: "x", path: "/x", canBeTargeted: false }] }));
    }) as unknown as typeof fetch;
    const r = await recommendProductTargets(owner, [listing], config, recFake);
    if (!r.ok) throw new Error(r.message);
    expect(r.products).toEqual([{ asin: "B0ZZREC001", theme: "Similar items" }]); // 広告する商品そのものは落とす
    expect(r.categories.map((c) => c.id)).toEqual(["2", "1"]); // 細かいものから。狙えないものは落とす
    expect(r.own.every((o) => o.asin !== l.asin.toUpperCase())).toBe(true);
    expect(r.note).toBeNull();
    expect(sent.map((x) => x.path).sort()).toEqual(["/sp/targets/categories/recommendations", "/sp/targets/products/recommendations"]);
    expect(sent.find((x) => x.path.includes("products"))!.headers["Content-Type"]).toBe("application/vnd.spproductrecommendation.v3+json");
    expect(sent.find((x) => x.path.includes("products"))!.body).toMatchObject({ adAsins: [l.asin], locale: "ja_JP" });
    // 広告 API がない環境：自社の機種だけ出し、理由を付ける
    const none = await recommendProductTargets(owner, [listing], null, recFake);
    expect(none).toMatchObject({ ok: true, products: [], categories: [], note: expect.stringContaining("広告 API") });
  });
});
