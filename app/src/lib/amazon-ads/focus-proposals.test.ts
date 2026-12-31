// 自社商品と想定敵の広告を保つ案（テスト用 DB。広告 API はまねる。ASIN・名前・数字は作ったダミー）
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { approveProposal, generateProposals, listOpenProposals, rejectProposal } from "@/lib/amazon-ads/proposals";
import { addRival } from "@/lib/amazon-ads/rivals";
import { getPool, query, withActor } from "@/lib/db";

const profit = { id: 0 };
vi.mock("@/lib/gross-profit", () => ({ getMonthProfit: async () => ({ rows: [{ skuId: profit.id, row: { gross: 30000, revenue: 100000 } }] }) }));
const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 6).toString("base64") })!;
const NOW = new Date("2026-05-20T03:00:00Z");
const bodies: { targets: Record<string, unknown>[] }[] = [];
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  if (url.hostname === "api.amazon.co.jp") return new Response(JSON.stringify({ access_token: "Atza|test" }));
  bodies.push(JSON.parse(String(init?.body)));
  return new Response(JSON.stringify({ success: [{ index: 0, target: { targetId: String(97900 + bodies.length) } }], error: [] }), { status: 207 });
}) as unknown as typeof fetch;

let owner = 0;
const C = { ownProduct: "97001", ownKeyword: "97002", rival: "97003", auto: "97004" };
const mine = async (c: string) => (await listOpenProposals()).filter((p) => p.campaignId === c).map((p) => [p.kind, p.keyword, p.proposedValue]);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
  await withActor({ kind: "user", userId: owner }, async (c) => {
    await c.query("UPDATE core.amazon_listings SET active = false");
    const listing: number[] = [];
    for (const i of [0, 1]) {
      const id = (await c.query<{ id: number }>("INSERT INTO core.skus (code, name, kind, list_price) VALUES ($1, $1, 'pc', 200000) RETURNING id::int AS id", [`ZB-T-FP${i}`])).rows[0].id;
      if (i === 0) profit.id = id;
      await c.query("INSERT INTO core.fba_inventory_snapshots (captured_at, sku_id, fulfillable) VALUES ('2026-05-19T00:00:00Z', $1, 5)", [id]);
      listing.push((await c.query<{ id: number }>("INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', $2, $3) RETURNING id::int AS id", [id, `ZB-T-FP${i}`, `B0TESTFP0${i}`])).rows[0].id);
    }
    for (const [id, purpose, targeting] of [[C.ownProduct, "own", "product"], [C.ownKeyword, "own", "manual"], [C.rival, "rival", "product"], [C.auto, null, "auto"]] as const) {
      await c.query("INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting, synced_at) VALUES ($1, 'sp', $1, 'ENABLED', 1000, $2, now())", [id, targeting === "auto" ? "auto" : "manual"]);
      await c.query("INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ($1 || '1', $1, 'sp', 'g', 'ENABLED', 40)", [id]);
      await c.query("INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ($1 || '2', $1 || '1', $1, 'sp', 'ENABLED', '{B0TESTFP00,B0TESTFP01}')", [id]);
      await c.query("INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-05-10', $1, 5000, 100, 4000, 1000000, 5, 5)", [id]);
      if (purpose)
        await c.query(
          `INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sp_targets, created_by, purpose, status, campaign_id, ad_group_id, ad_id, decided_by, decided_at)
           VALUES ('sp', $1, $2, $3, 1000, 30, $4, $5, $6, $7, 'created', $2, $2 || '1', $2 || '2', $6, now())`,
          [targeting, id, listing[0], targeting === "manual" ? '[{"keyword":"x","matchType":"EXACT","bid":null}]' : "[]", targeting === "product" ? '[{"type":"asin","id":"B0ZZRIVAL9","matchType":"PRODUCT_EXACT","label":"","source":"own","bid":null}]' : "[]", owner, purpose],
        );
    }
    // 自社商品：1つはもう狙っている。よく売れているキーワード（ふつうなら入札を上げる案が出る）
    await c.query(`INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, match_type, expression, state, bid) VALUES
      ('970013', '97001', '970011', 'sp', 'ad_group', 'product', 'PRODUCT_EXACT', 'B0TESTFP00', 'ENABLED', 30), ('970023', '97002', '970021', 'sp', 'ad_group', 'keyword', 'PHRASE', 'zero-craft', 'ENABLED', 30)`);
    await c.query(`INSERT INTO core.ad_target_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, impressions, clicks, cost, sales, orders, units) VALUES ('2026-05-18', 'sp', '97002', '970021', '970023', 'x', 1000, 50, 1000, 600000, 3, 3)`);
    // オートで売れた語句（自社商品の広告には足さない）
    await c.query(`INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_text, search_term, impressions, clicks, cost, sales, orders, units) VALUES ('2026-05-18', 'sp', '97004', '970041', 'x', 'てすと ゲーミングpc', 500, 20, 800, 600000, 3, 3)`);
  });
  const r = { scope: "all", label: "", kind: "asin" as const };
  await addRival(owner, { ...r, stance: "target", value: "B0ZZRIVAL1" });
  await addRival(owner, { ...r, stance: "avoid", value: "B0ZZAVOID1" });
  await generateProposals({ kind: "system" }, NOW);
});
afterAll(async () => {
  await getPool().end();
});

it("足りない出品・当てる相手を足す案、オートで当てない相手を除外する案を出す。自社商品の広告は上げず、語句も足さない", async () => {
  expect(await mine(C.ownProduct)).toEqual([["product_add", "B0TESTFP01", 30]]);
  expect(await mine(C.ownKeyword)).toEqual([]);
  expect(await mine(C.rival)).toEqual([["product_add", "B0ZZRIVAL1", 30]]);
  expect(await mine(C.auto)).toEqual([["product_negative", "B0ZZAVOID1", null]]);
});

it("承認したら広告 API に送り、写しに残す。見送った案は、もう出さない", async () => {
  const open = (await listOpenProposals()).filter((p) => p.kind.startsWith("product_"));
  const by = (c: string) => open.find((p) => p.campaignId === c)!.id;
  expect(await approveProposal(owner, by(C.rival), config, fake)).toMatchObject({ ok: true });
  expect(await approveProposal(owner, by(C.auto), config, fake)).toMatchObject({ ok: true });
  expect(await rejectProposal(owner, by(C.ownProduct))).toMatchObject({ ok: true });
  const product = (id: string) => ({ productTarget: { matchType: "PRODUCT_EXACT", product: { productId: id }, productIdType: "ASIN" } });
  expect(bodies.map((b) => b.targets[0])).toEqual([
    { adGroupId: "970031", adProduct: "SPONSORED_PRODUCTS", negative: false, state: "ENABLED", targetType: "PRODUCT", targetDetails: product("B0ZZRIVAL1"), bid: { bid: 30 } },
    { adGroupId: "970041", adProduct: "SPONSORED_PRODUCTS", negative: true, state: "ENABLED", targetType: "PRODUCT", targetDetails: product("B0ZZAVOID1") },
  ]);
  expect(await query("SELECT target_type, negative, expression, bid FROM core.ad_targets WHERE target_id LIKE '9790_' ORDER BY target_id")).toEqual([
    { target_type: "product", negative: false, expression: "B0ZZRIVAL1", bid: 30 },
    { target_type: "product", negative: true, expression: "B0ZZAVOID1", bid: null },
  ]);
  await generateProposals({ kind: "system" }, NOW);
  for (const c of Object.values(C)) expect(await mine(c)).toEqual([]);
});
