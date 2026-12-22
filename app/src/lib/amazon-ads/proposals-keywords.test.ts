// 入札・キーワードの変更案（テスト用 DB。広告 API はまねる。キーワード・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { approveProposal, generateProposals, getTargetRatioPct, listOpenProposals, setTargetRatioPct } from "@/lib/amazon-ads/proposals";
import { getPool, query, withActor } from "@/lib/db";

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
  if (url.pathname === "/adsApi/v1/create/targets") {
    const t = body.targets[0];
    const id = !t.negative ? "91399" : t.targetDetails.keywordTarget.keyword === "中古 pc" ? "91398" : "91397";
    return json({ success: [{ index: 0, target: { targetId: id } }], error: [] }, 207);
  }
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
  // キャンペーンの直近の実績：成約率5%（注文5件・100クリック）→ 要るクリック数は下限の100（追加設計書 4章）
  for (const c of ["91001", "92001"])
    await db.query(`INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-05-01', $1, 5000, 100, 8000, 500000, 5, 5)`, [c]);
  // 実績は日ごとの表に（きのうまでの日付）
  const stat = (p: string, c: string, g: string, t: string, text: string, clicks: number, orders: number, cost: number, sales: number) =>
    db.query(
      `INSERT INTO core.ad_target_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, impressions, clicks, cost, sales, orders, units)
       VALUES ('2026-05-18', $1, $2, $3, $4, $5, 1000, $6, $7, $8, $9, $9)`,
      [p, c, g, t, text, clicks, cost, sales, orders],
    );
  await stat("sp", "91001", "91201", "91301", "ゲーミングpc", 120, 2, 4000, 10000); // 要るクリック数に届き ACOS 40% → 下げる
  await stat("sp", "91001", "91201", "91302", "rtx5070 pc", 12, 2, 1000, 100000); // 注文2件・ACOS 1% → 上げる
  await stat("sp", "91001", "91201", "91303", "広告グループの入札", 130, 0, 5000, 0); // 自分の入札額がない → 出さない
  await stat("sd", "92001", "92201", "92301", "B0OTHER002", 120, 0, 2100, 0); // 届いて売れない → 下げる
  const term = (t: string, clicks: number, orders: number, cost: number, sales: number) =>
    db.query(
      `INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, match_type, search_term, impressions, clicks, cost, sales, orders, units)
       VALUES ('2026-05-18', 'sp', '91001', '91201', '91302', 'rtx5070 pc', 'BROAD', $1, 500, $2, $3, $4, $5, $5)`,
      [t, clicks, cost, sales, orders],
    );
  await term("ゲーミングpc 白", 20, 3, 2000, 300000); // 足す
  await term("ゲーミングＰＣ", 20, 3, 2000, 300000); // もう完全一致である（全角でも同じ）→ 出さない
  await term("中古 pc", 120, 0, 9600, 0); // 要るクリック数に届いて注文0件 → 除外
  await term("白 ゲーミング", 12, 0, 960, 0); // 届かない → 保留（除外しない）
  await term("b0abcdefgh", 130, 0, 5000, 0); // ASIN → 出さない
  await term("ryzen 7 9700x", 3, 0, 240, 0); // 部品の名前だけ → 実績を待たずに除外
  await term("9700x ゲーミングpc", 3, 0, 240, 0); // PC を表す言葉が付いている → 守る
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
      ["keyword_negative", null, "ryzen 7 9700x", null, null],
      ["keyword_negative", null, "中古 pc", null, null],
    ]);
    expect(ps.find((p) => p.keyword === "ryzen 7 9700x")!.reason).toContain("部品の名前だけ");
    expect(ps.find((p) => p.keyword === "中古 pc")!.reason).toContain("判定に使ったクリック 120回／要るクリック 100回");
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
      ["POST", "/adsApi/v1/create/targets"],
    ]);
    expect(calls[3].body).toMatchObject({ targets: [{ adGroupId: "91201", negative: false, bid: { bid: 110 }, targetDetails: { keywordTarget: { keyword: "ゲーミングpc 白", matchType: "EXACT" } } }] });
    expect(await query(`SELECT target_id, bid FROM core.ad_targets WHERE target_id IN ('91301','92301') ORDER BY 1`)).toEqual([
      { target_id: "91301", bid: 56 },
      { target_id: "92301", bid: 21 },
    ]);
    expect(await query(`SELECT target_id, negative, expression, bid FROM core.ad_targets WHERE target_id IN ('91397','91398','91399') ORDER BY 1`)).toEqual([
      { target_id: "91397", negative: true, expression: "ryzen 7 9700x", bid: null },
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
  it("時間帯の自動運用中のターゲットは、基本の入札を元に案を作り、承認したら基本の入札を書き換える（入札を書くのは1か所）", async () => {
    const db = getPool();
    // 運用ルールを始めるのは人だけ（代表として入れる）
    await db.query(`SELECT set_config('app.actor_kind', 'user', false), set_config('app.actor_user_id', $1, false)`, [String(owner)]);
    const [active] = (await db.query<{ id: number }>(`SELECT id FROM core.ad_pacing_rules WHERE status = 'active'`)).rows;
    const ruleId =
      active?.id ??
      (await db.query<{ id: number }>(`INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by) VALUES ('active', 17, 23, 50, 150, $1) RETURNING id`, [owner])).rows[0].id;
    await db.query(`INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) VALUES ($1, '91001') ON CONFLICT DO NOTHING`, [ruleId]);
    await db.query(
      `INSERT INTO core.ad_pacing_bases (rule_id, target_id, campaign_id, base_bid, last_bid) VALUES ($1, '91301', '91001', 100, 65)
       ON CONFLICT (rule_id, target_id) DO UPDATE SET base_bid = 100, last_bid = 65`,
      [ruleId],
    );
    await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
    await db.query(`UPDATE core.ad_targets SET bid = 65 WHERE target_id = '91301'`); // いまの入札は自動運用が動かした値
    await generateProposals({ kind: "system" }, NOW);
    const p = (await mine()).find((x) => x.targetId === "91301")!;
    expect([p.currentValue, p.proposedValue]).toEqual([100, 70]); // 基本の入札 100 から 3割まで
    expect(p.reason).toContain("時間帯の自動運用の基本の入札");
    expect(await approveProposal(owner, p.id, config, fake)).toMatchObject({ ok: true });
    expect(await query(`SELECT base_bid FROM core.ad_pacing_bases WHERE rule_id = $1 AND target_id = '91301'`, [ruleId])).toEqual([{ base_bid: 70 }]);
    // 後始末：このテストで始めたルールは止める（ほかのテストの自動運用に混ざらないように）
    await db.query(`SELECT set_config('app.actor_kind', 'user', false), set_config('app.actor_user_id', $1, false)`, [String(owner)]);
    if (!active) await db.query(`UPDATE core.ad_pacing_rules SET status = 'stopped', stopped_by = $2, stopped_at = now() WHERE id = $1`, [ruleId, owner]);
    else await db.query(`DELETE FROM core.ad_pacing_campaigns WHERE rule_id = $1 AND campaign_id = '91001'`, [ruleId]);
    await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  });
});

describe("判定の期間（直近14日は必ず見る。届かないときだけ最長90日。追加設計書 13章）", () => {
  const C = "7790001";
  const G = "7790201";
  const SALE_DAY = "2026-05-12";
  let ratioBefore = 80;
  const ours = async () => (await listOpenProposals()).filter((p) => p.campaignId === C);
  /** 日ごとの実績。[日付, クリック, 注文]。クリック単価25円・1件1,500円 */
  type Rows = [string, number, number][];
  const target = async (id: string, text: string, bid: number, rows: Rows) => {
    const db = getPool();
    await db.query(
      `INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, match_type, expression, state, bid) VALUES ($1, $2, $3, 'sp', 'ad_group', 'keyword', 'EXACT', $4, 'ENABLED', $5)`,
      [id, C, G, text, bid],
    );
    for (const [d, clicks, orders] of rows)
      await db.query(
        `INSERT INTO core.ad_target_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, impressions, clicks, cost, sales, orders, units) VALUES ($1, 'sp', $2, $3, $4, $5, 1000, $6, $7, $8, $9, $9)`,
        [d, C, G, id, text, clicks, clicks * 25, orders * 1500, orders],
      );
  };
  const term = async (text: string, rows: Rows) => {
    for (const [d, clicks, orders] of rows)
      await getPool().query(
        `INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, match_type, search_term, impressions, clicks, cost, sales, orders, units)
         VALUES ($1, 'sp', $2, $3, '7790301', 'x', 'BROAD', $4, 1000, $5, $6, $7, $8, $8)`,
        [d, C, G, text, clicks, clicks * 25, orders * 1500, orders],
      );
  };

  beforeAll(async () => {
    const db = getPool();
    await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
    await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, targeting, synced_at) VALUES ($1, 'sp', 'テスト 判定の期間', 'ENABLED', 'manual', now())`, [C]);
    await db.query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ($1, $2, 'sp', '期間', 'ENABLED', 30)`, [G, C]);
    // 成約率10%（注文10件・100クリック）→ 要るクリック数は下限の100。目標 21.8%。1クリックの上限は 1,500円 × 10% × 21.8% ＝ 32円
    await db.query(`INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-05-01', $1, 5000, 100, 2500, 15000, 10, 10)`, [C]);
    await target("7790301", "直近だけ不調", 30, [["2026-05-19", 120, 3], ["2026-05-08", 400, 40]]); // 1日で100に届く。1日なら ACOS 66.7%、14日なら 20.2%
    await target("7790302", "さかのぼって届く", 30, [["2026-05-19", 60, 0], ["2026-04-30", 60, 0]]); // 14日では60。20日で120
    await target("7790303", "セールの日だけ", 50, [[SALE_DAY, 120, 0]]); // 入札が上限32円を超えているが、数える実績がない
    await target("7790304", "セールでない日もある", 50, [[SALE_DAY, 120, 0], ["2026-05-19", 1, 0]]); // 比べる用：1クリックでもあれば上限まで下げる
    await term("直近だけ売れない", [["2026-05-19", 110, 0], ["2026-05-08", 400, 50]]); // 1日なら除外、14日なら追加
    await term("ryzen 5 9600x", [[SALE_DAY, 3, 0]]); // 部品の名前だけ。セールの日にしか実績がない
    // セール（登録・承認は人、始まり・終わりはシステム）
    const id = await withActor({ kind: "user", userId: owner }, async (c) => {
      const r = await c.query<{ id: number }>(
        `INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, created_by) VALUES ('テスト 期間のセール', $1, '2026-05-12T00:00:00+09:00', '2026-05-13T00:00:00+09:00', 130, $2) RETURNING id::int AS id`,
        [[C], owner],
      );
      await c.query(`UPDATE core.ad_sales SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [r.rows[0].id, owner]);
      return r.rows[0].id;
    });
    await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.ad_sales SET status = 'ended' WHERE id = $1`, [id]));
    // 目標の割合はほかのテストも変えるので、ここでは80%にそろえ、終わったら戻す
    ratioBefore = await getTargetRatioPct();
    await setTargetRatioPct({ kind: "user", userId: owner }, 80);
    await generateProposals({ kind: "system" }, NOW);
  });
  afterAll(async () => {
    await setTargetRatioPct({ kind: "user", userId: owner }, ratioBefore);
  });

  it("入札：1日で要るクリック数に届いても14日で判定する。14日で届かなければさかのぼる", async () => {
    const ps = await ours();
    expect(ps.find((p) => p.targetId === "7790301")).toBeUndefined(); // 14日の ACOS は目標の近く → 案なし
    const back = ps.find((p) => p.targetId === "7790302")!;
    expect([back.currentValue, back.proposedValue]).toEqual([30, 21]);
    expect(back.reason).toContain("判定に使ったクリック 120回／要るクリック 100回、直近20日");
  });

  it("検索語句：直近だけ見れば除外でも、14日で売れていれば除外せず、完全一致で足す", async () => {
    const ps = (await ours()).filter((p) => p.keyword === "直近だけ売れない");
    expect(ps.map((p) => [p.kind, p.proposedValue])).toEqual([["keyword_add", 28]]);
    expect(ps[0].reason).toContain("直近14日");
  });

  it("数える実績がない対象（セールの日の行しかない）は、入札も検索語句も飛ばす", async () => {
    const ps = await ours();
    expect(ps.find((p) => p.targetId === "7790303")).toBeUndefined();
    expect(ps.find((p) => p.keyword === "ryzen 5 9600x")).toBeUndefined();
    // 飛ばしていなければ「1クリックの上限を超えています」の案が出る条件であること
    expect(ps.find((p) => p.targetId === "7790304")).toMatchObject({ currentValue: 50, proposedValue: 32 });
  });
});
