// 入札・キーワードの変更案（テスト用 DB。広告 API はまねる。キーワード・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { approveProposal, generateProposals, listOpenProposals } from "@/lib/amazon-ads/proposals";
import { getPool, query } from "@/lib/db";

// 損益分岐 27.3%・目標（80%）21.8% にする
const profit = { id: 0 };
vi.mock("@/lib/gross-profit", () => ({ getMonthProfit: async () => ({ rows: [{ skuId: profit.id, row: { gross: 30000, revenue: 100000 } }] }) }));

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 6).toString("base64") })!;
const NOW = new Date("2026-05-20T03:00:00Z");
const calls: { method: string; path: string; body: unknown }[] = [];
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "api.amazon.co.jp") return json({ access_token: "Atza|test" });
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ method: init?.method ?? "GET", path: url.pathname, body });
  if (url.pathname === "/adsApi/v1/update/targets") return json({ success: [{ index: 0, target: {} }], error: [] }, 207);
  if (url.pathname === "/adsApi/v1/create/targets") return json({ success: [{ index: 0, target: { targetId: body.targets[0].negative ? "91398" : "91399" } }], error: [] }, 207);
  if (url.pathname === "/sd/targets" && init?.method === "PUT") return json([{ code: "SUCCESS", targetId: 92301 }]);
  return json({}, 404);
}) as unknown as typeof fetch;

let owner = 0;
const mine = async () =>
  (await listOpenProposals()).filter((p) => ["91001", "92001"].includes(p.campaignId)).sort((a, b) => a.kind.localeCompare(b.kind) || (a.keyword ?? "").localeCompare(b.keyword ?? ""));

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  profit.id = (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'"))[0].id;
  await saveAdsConnection(owner, config, "Atzr|refresh-dummy", { profileId: "1234567890", name: "テストストア" });
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, targeting, synced_at) VALUES
    ('91001', 'sp', 'テスト マニュアル', 'ENABLED', 'manual', now()), ('92001', 'sd', 'テスト SD', 'ENABLED', NULL, now())`);
  await db.query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES
    ('91201', '91001', 'sp', 'キーワード', 'ENABLED', 40), ('92201', '92001', 'sd', 'SD', 'ENABLED', 30)`);
  await db.query(`INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, match_type, expression, state, bid) VALUES
    ('91301', '91001', '91201', 'sp', 'ad_group', 'keyword', 'EXACT', 'ゲーミングpc', 'ENABLED', 80),
    ('91302', '91001', '91201', 'sp', 'ad_group', 'keyword', 'BROAD', 'rtx5070 pc', 'ENABLED', 60),
    ('91303', '91001', '91201', 'sp', 'ad_group', 'keyword', 'PHRASE', '広告グループの入札', 'ENABLED', NULL),
    ('92301', '92001', '92201', 'sd', 'ad_group', 'product', 'manual', 'B0OTHER002', 'ENABLED', 30)`);
  const stat = (p: string, c: string, g: string, t: string, text: string, clicks: number, orders: number, cost: number, sales: number) =>
    db.query(
      `INSERT INTO core.ad_target_stats (ad_product, period_start, period_end, campaign_id, ad_group_id, target_id, target_text, impressions, clicks, cost, sales, orders, units)
       VALUES ($1, '2026-05-05', '2026-05-18', $2, $3, $4, $5, 1000, $6, $7, $8, $9, $9)`,
      [p, c, g, t, text, clicks, cost, sales, orders],
    );
  await stat("sp", "91001", "91201", "91301", "ゲーミングpc", 20, 2, 4000, 10000); // ACOS 40% → 下げる
  await stat("sp", "91001", "91201", "91302", "rtx5070 pc", 12, 2, 1000, 100000); // ACOS 1% → 上げる
  await stat("sp", "91001", "91201", "91303", "広告グループの入札", 30, 0, 5000, 0); // 自分の入札額がない → 出さない
  await stat("sd", "92001", "92201", "92301", "B0OTHER002", 16, 0, 2100, 0); // 売れない → 下げる
  const term = (t: string, clicks: number, orders: number, cost: number, sales: number) =>
    db.query(
      `INSERT INTO core.ad_search_term_stats (ad_product, period_start, period_end, campaign_id, ad_group_id, target_id, target_text, match_type, search_term, impressions, clicks, cost, sales, orders, units)
       VALUES ('sp', '2026-05-05', '2026-05-18', '91001', '91201', '91302', 'rtx5070 pc', 'BROAD', $1, 500, $2, $3, $4, $5, $5)`,
      [t, clicks, cost, sales, orders],
    );
  await term("ゲーミングpc 白", 20, 3, 2000, 300000); // 足す
  await term("ゲーミングＰＣ", 20, 3, 2000, 300000); // もう完全一致である（全角でも同じ）→ 出さない
  await term("中古 pc", 12, 0, 1600, 0); // 除外
  await term("b0abcdefgh", 30, 0, 5000, 0); // ASIN → 出さない
});
afterAll(async () => {
  await getPool().end();
});

describe("入札・キーワードの変更案", () => {
  it("キーワード・ターゲットの実績から入札、検索語句からキーワードの追加・除外の案を作る", async () => {
    await generateProposals({ kind: "system" }, NOW);
    const ps = await mine();
    expect(ps.map((p) => [p.kind, p.targetId ?? null, p.keyword, p.currentValue, p.proposedValue])).toEqual([
      ["bid", "91301", null, 80, 56],
      ["bid", "91302", null, 60, 69],
      ["bid", "92301", null, 30, 21],
      ["keyword_add", null, "ゲーミングpc 白", null, 110],
      ["keyword_negative", null, "中古 pc", null, null],
    ]);
    expect(ps.find((p) => p.targetId === "91301")).toMatchObject({ targetText: "ゲーミングpc", targetMatch: "EXACT" });
  });

  it("承認して反映：入札は v1 の update / SD の PUT、キーワードは v1 の create（完全一致）。写しも合わせる", async () => {
    for (const p of await mine()) expect(await approveProposal(owner, p.id, config, fake)).toMatchObject({ ok: true });
    expect(calls.map((c) => [c.method, c.path])).toEqual([
      ["POST", "/adsApi/v1/update/targets"],
      ["POST", "/adsApi/v1/update/targets"],
      ["PUT", "/sd/targets"],
      ["POST", "/adsApi/v1/create/targets"],
      ["POST", "/adsApi/v1/create/targets"],
    ]);
    expect(calls[3].body).toMatchObject({ targets: [{ adGroupId: "91201", negative: false, bid: { bid: 110 }, targetDetails: { keywordTarget: { keyword: "ゲーミングpc 白", matchType: "EXACT" } } }] });
    expect(await query(`SELECT target_id, bid FROM core.ad_targets WHERE target_id IN ('91301','92301') ORDER BY 1`)).toEqual([
      { target_id: "91301", bid: 56 },
      { target_id: "92301", bid: 21 },
    ]);
    expect(await query(`SELECT target_id, negative, expression, bid FROM core.ad_targets WHERE target_id IN ('91398','91399') ORDER BY 1`)).toEqual([
      { target_id: "91398", negative: true, expression: "中古 pc", bid: null },
      { target_id: "91399", negative: false, expression: "ゲーミングpc 白", bid: 110 },
    ]);
  });

  it("作り直しても、足した・除外したキーワードの案はもう出ない。入札が変わったターゲットは新しい額で考え直す", async () => {
    await generateProposals({ kind: "system" }, NOW);
    const kinds = (await mine()).map((p) => [p.kind, p.keyword ?? p.targetId, p.currentValue]);
    expect(kinds.filter((k) => k[0] !== "bid")).toEqual([]);
    expect(kinds).toContainEqual(["bid", "91301", 56]);
  });

  it("入札が案を作ったときから変わっていたら反映しない", async () => {
    const [p] = (await mine()).filter((x) => x.targetId === "91301");
    await getPool().query(`UPDATE core.ad_targets SET bid = 50 WHERE target_id = '91301'`);
    const n = calls.length;
    expect((await approveProposal(owner, p.id, config, fake)).ok).toBe(false);
    expect(calls.length).toBe(n);
  });
});
