// 新しい広告の設定を Claude に考えてもらう（テスト用 DB。広告 API と Claude API はまねる。名前・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { listDrafts } from "@/lib/amazon-ads/create";
import { planWithClaude } from "@/lib/amazon-ads/plan";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64") })!;
const env = { ANTHROPIC_API_KEY: "sk-ant-test-dummy" };
let owner = 0;
let l1 = 0;
let l2 = 0;
let askedAsins: string[] = [];
const ads = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  if (url.pathname === "/sp/targets/keywords/recommendations") {
    askedAsins = JSON.parse(String(init?.body)).asins;
    return json({
      keywordTargetList: [
        { keyword: "ゲーミングpc", bidInfo: [{ matchType: "EXACT", suggestedBid: { rangeMedian: 90 } }, { matchType: "PHRASE", suggestedBid: { rangeMedian: 75 } }] },
        { keyword: "rtx5070 pc", bidInfo: [{ matchType: "EXACT", suggestedBid: { rangeMedian: 60 } }] },
      ],
    });
  }
  if (url.pathname === "/sp/targets/products/recommendations") return json({ recommendations: [{ recommendedAsin: "B0ZZREC001", themes: ["Similar items"] }] });
  if (url.pathname === "/sp/targets/categories/recommendations") return json({ categories: [{ id: "2151981051", name: "デスクトップ", path: "/パソコン/デスクトップ", canBeTargeted: true }] });
  return json({}, 404);
}) as unknown as typeof fetch;
let claudeInput = "";
const claude = (text: string) =>
  (async (_: string | URL, init?: RequestInit) => {
    claudeInput = JSON.parse(String(init?.body)).messages[0].content;
    return new Response(JSON.stringify({ content: [{ type: "text", text }], usage: { output_tokens: 300 } }), { status: 200 });
  }) as unknown as typeof fetch;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  l1 = (await query<{ id: number }>("SELECT id::int AS id FROM core.amazon_listings WHERE seller_sku = 'ZB-G5060-R5-FBA'"))[0].id;
  l2 = (await query<{ id: number }>("SELECT id::int AS id FROM core.amazon_listings WHERE seller_sku = 'ZB-G5070-R7-FBA'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
});
afterAll(async () => {
  await getPool().end();
});

describe("Claude に新しい広告の設定を考えてもらう", () => {
  it("選んだ出品でオートとマニュアルの下書きを作る。言葉は Claude、入札・予算はプログラム", async () => {
    const answer = JSON.stringify({
      label: "RTX テスト",
      keywords: [
        { keyword: "ゲーミングpc", matchType: "PHRASE", source: "amazon" },
        { keyword: "rtx5070 pc", matchType: "EXACT", source: "amazon" },
        { keyword: "白いゲーミングpc", matchType: "BROAD", source: "idea" },
      ],
      note: "おすすめキーワードを中心に、型番の言葉は完全一致にしました。",
    });
    const r = await planWithClaude(owner, [l1, l2], 1500, { campaignFloor: null, config, f: ads, claudeFetch: claude(answer), env, now: new Date("2026-12-16T03:00:00Z") });
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(askedAsins).toEqual(["B0ZBDUMMY1", "B0ZBDUMMY2"]);
    expect(claudeInput).toContain("ゲーミングPC");
    expect(claudeInput).not.toContain("90"); // おすすめ入札の数字は Claude に渡さない
    const drafts = (await listDrafts()).open.filter((d) => r.draftIds.includes(d.id));
    const auto = drafts.find((d) => d.targeting === "auto")!;
    const manual = drafts.find((d) => d.targeting === "manual")!;
    expect(auto).toMatchObject({ name: "RTX テスト SPオート 2026-12", byAi: true, aiNote: "おすすめキーワードを中心に、型番の言葉は完全一致にしました。", keywords: [] });
    expect(auto.listings.map((l) => l.asin)).toEqual(["B0ZBDUMMY1", "B0ZBDUMMY2"]);
    // 基本の入札：完全一致のおすすめ（ゲーミングpc 90・rtx5070 pc 60）の真ん中 75。予算 1,500円をマニュアル 900・オート 600 に分ける
    expect(manual).toMatchObject({ name: "RTX テスト SPマニュアル 2026-12", defaultBid: 75, dailyBudget: 900 });
    expect(auto.dailyBudget).toBe(600);
    expect(manual.keywords.slice(0, 3)).toEqual([
      { keyword: "ゲーミングpc", matchType: "PHRASE", bid: 75 },
      { keyword: "rtx5070 pc", matchType: "EXACT", bid: 60 },
      { keyword: "白いゲーミングpc", matchType: "BROAD", bid: null },
    ]);
    // GPU が読めた機種は、GPU ごとのスペック指名の広告グループに分ける（完全一致。Claude の案とは別。追加設計書 6章・8章）
    expect(manual.keywords).toHaveLength(3);
    expect(manual.extraGroups.length).toBeGreaterThan(0);
    for (const g of manual.extraGroups) {
      expect(g.listingIds.length).toBeGreaterThan(0);
      expect(g.keywords.every((k: { matchType: string }) => k.matchType === "EXACT")).toBe(true);
    }
    const [call] = await query<{ route: string; purpose: string; contains_pii: boolean; status: string }>(
      `SELECT c.route, c.purpose, c.contains_pii, c.status FROM core.ai_calls c JOIN core.ad_campaign_drafts d ON d.ai_call_id = c.id WHERE d.id = $1`,
      [auto.id],
    );
    expect(call).toEqual({ route: "claude", purpose: "ads_campaign_plan", contains_pii: false, status: "ok" });
  });

  it("考えの説明に入力にない数字があれば使わない。答えの形がちがう・鍵がないときは作らない", async () => {
    const answer = JSON.stringify({ label: "数字テスト", keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT" }], note: "1日 3,000円 にすると売れます。" });
    const r = await planWithClaude(owner, [l1], 1000, { campaignFloor: null, config, f: ads, claudeFetch: claude(answer), env });
    if (!r.ok) throw new Error(r.message);
    const d = (await listDrafts()).open.find((x) => x.id === r.draftIds[0])!;
    expect(d).toMatchObject({ byAi: true, aiNote: null });
    expect(await planWithClaude(owner, [l1], 1000, { campaignFloor: null, config, f: ads, claudeFetch: claude("わかりません"), env })).toMatchObject({ ok: false, message: expect.stringContaining("形") });
    expect(await planWithClaude(owner, [l1], 1000, { campaignFloor: null, config, f: ads, claudeFetch: claude("{}"), env: {} })).toMatchObject({ ok: false, message: expect.stringContaining("Claude API") });
    expect(await planWithClaude(owner, [999999], 1000, { campaignFloor: null, config, f: ads, claudeFetch: claude("{}"), env })).toMatchObject({ ok: false });
  });

  it("選んだ種類（オート・マニュアル・商品ターゲティング）をまとめて作る。予算は割合で分け、競合はカタログで見つかった商品から選ぶ", async () => {
    const searched: string[] = [];
    const catalog = {
      async searchCatalog(q: string) {
        searched.push(q);
        return [
          { asin: "B0ZZCOMP01", title: "ゲーミングPC RTX 5070 Ryzen 7 他社", brand: "OTHER" },
          { asin: "B0ZBDUMMY2", title: "自社の機種", brand: "ZB" }, // 自社の ASIN（とそのブランド）は外れる
          { asin: "B0ZZCOMP02", title: "自社ブランドの別の商品", brand: "ZB" },
        ];
      },
    };
    const answer = JSON.stringify({
      label: "3種テスト",
      keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT", source: "amazon" }],
      categories: ["2151981051", "9999"], // 候補にない id は捨てる
      competitors: ["B0ZZCOMP01", "B0ZZCOMP02", "B0ZZFAKE99"], // 候補にない・自社ブランドは捨てる
      own: ["B0ZBDUMMY2"],
      note: "近い機種と競合を狙います。",
    });
    const r = await planWithClaude(owner, [l1], 1500, {
      campaignFloor: null,
      config, f: ads, claudeFetch: claude(answer), env, now: new Date("2026-12-16T03:00:00Z"),
      weights: { auto: 3, manual: 5, product: 2 }, catalog,
    });
    if (!r.ok) throw new Error(r.message);
    expect(searched).toEqual(["ゲーミングpc", "rtx5070 pc"]);
    expect(claudeInput).toContain("B0ZZCOMP01");
    expect(claudeInput).not.toContain("B0ZZCOMP02");
    const drafts = (await listDrafts()).open.filter((d) => r.draftIds.includes(d.id));
    expect(drafts.map((d) => [d.targeting, d.name, d.dailyBudget])).toEqual([
      ["auto", "3種テスト SPオート 2026-12", 400],
      ["manual", "3種テスト SPマニュアル 2026-12", 800], // 750 → 700、端数の 100 は割合のいちばん大きいマニュアルへ
      ["product", "3種テスト SP商品 2026-12", 300],
    ]);
    const product = drafts.find((d) => d.targeting === "product")!;
    expect(product.spTargets.map((t) => [t.type, t.id, t.source])).toEqual([
      ["category", "2151981051", "amazon"],
      ["asin", "B0ZZCOMP01", "competitor"],
      ["asin", "B0ZBDUMMY2", "own"],
      ["asin", "B0ZZREC001", "amazon"],
    ]);
    expect(r.message).toContain("下書きを3つ");
  });

  it("商品ターゲティングだけ：キーワードは要らない。カタログを探せない環境では、ほかの狙う先で作る", async () => {
    const answer = JSON.stringify({ label: "商品だけ", keywords: [], categories: ["2151981051"], competitors: [], own: [], note: "" });
    const r = await planWithClaude(owner, [l1], 500, { campaignFloor: null, config, f: ads, claudeFetch: claude(answer), env, weights: { product: 1 }, catalog: null });
    if (!r.ok) throw new Error(r.message);
    expect(r.draftIds).toHaveLength(1);
    expect(r.message).toContain("SP-API のカタログを探せない");
    const d = (await listDrafts()).open.find((x) => x.id === r.draftIds[0])!;
    expect(d).toMatchObject({ targeting: "product", dailyBudget: 500 });
    expect(await planWithClaude(owner, [l1], 500, { campaignFloor: null, config, f: ads, claudeFetch: claude(answer), env, weights: {} })).toMatchObject({ ok: false });
  });
});

describe("本数の上限", () => {
  it("1本あたりの予算が1日10クリックぶんに届かなければ作らない", async () => {
    const answer = JSON.stringify({ label: "本数", keywords: [{ keyword: "ゲーミングpc", matchType: "EXACT" }], note: "" });
    // 1,000円を2本に分けると500円ずつ。最低800円に届かない
    const r = await planWithClaude(owner, [l1], 1000, { campaignFloor: 800, config, f: ads, claudeFetch: claude(answer), env });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("1日10クリックぶん") });
  });
});
