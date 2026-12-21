// 広告の1日の上限の内訳：PC・小物（テスト用 DB。名前・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { budgetCapStatus, campaignGroups, setBudgetCap, setSubcap, subcapCheck, subcapStatus } from "@/lib/amazon-ads/cap";
import { approveProposal } from "@/lib/amazon-ads/proposals";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64") })!;
const noFetch = (async () => {
  throw new Error("内訳の上限で止まるはずなので、広告 API は呼ばない");
}) as unknown as typeof fetch;
let owner = 0;
const stamp = String(Date.now()).slice(-6);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  // PC の広告（広告している機種がない＝PC 扱い）と、小物だけを広告しているキャンペーン
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('94101', 'sp', 'テスト 内訳 PC', 'ENABLED', 1000, now()) ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('94102', 'sp', 'テスト 内訳 小物', 'ENABLED', 300, now()) ON CONFLICT DO NOTHING`);
  const sku = (await db.query<{ id: number }>(`INSERT INTO core.skus (code, name, kind) VALUES ($1, 'テスト 小物 RTX 5070 用ケーブル', 'parts') RETURNING id::int AS id`, [`ZB-T-PARTS-${stamp}`])).rows[0];
  await db.query(`INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', $2, $3)`, [sku.id, `ZB-TP-${stamp}`, `B0TP${stamp}`]);
  await db.query(`INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ('94102001', '94102000', '94102', 'sp', 'ENABLED', $1) ON CONFLICT DO NOTHING`, [[`B0TP${stamp}`]]);
  await setBudgetCap(owner, 1_000_000);
});
afterAll(async () => {
  // 内訳の上限は消せないので、ほかのテストに効かない大きな額にしておく
  await setSubcap(owner, "pc", 1_000_000);
  await setSubcap(owner, "parts", 1_000_000);
  await getPool().end();
});

describe("セール専用のキャンペーンは、終わる日時を過ぎたら配信中に数えない（追加設計書 7章）", () => {
  it("終わったキャンペーンの予算は、全体・内訳の配信中の合計から外れる", async () => {
    const db = getPool();
    await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
    await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('94103', 'sp', 'テスト セール専用', 'ENABLED', 700, now()) ON CONFLICT DO NOTHING`);
    const before = (await budgetCapStatus()).used;
    const pcBefore = (await subcapStatus()).pc.used;
    const listing = (await query<{ id: number }>(`SELECT id::int AS id FROM core.amazon_listings ORDER BY id LIMIT 1`))[0].id;
    await db.query(
      `INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, created_by, status, decided_by, decided_at, campaign_id, ends_at)
       VALUES ('sp', 'auto', 'テスト セール専用', $1, 700, 40, '[]', $2, 'failed', $2, now(), '94103', now() - interval '1 minute')`,
      [listing, owner],
    );
    expect((await budgetCapStatus()).used).toBe(before - 700);
    expect((await subcapStatus()).pc.used).toBe(pcBefore - 700);
  });
});

describe("広告の1日の上限の内訳（PC・小物）", () => {
  it("超えるかの確かめ（決めていなければ止めない。下げるのはよい）", () => {
    const st = { pc: { cap: 3000, used: 2500 }, parts: { cap: null, used: 900 } };
    expect(subcapCheck(st, "pc", 500)).toEqual({ ok: true });
    expect(subcapCheck(st, "pc", 600)).toMatchObject({ ok: false, message: expect.stringContaining("PCの1日の上限 3,000円を超えます") });
    expect(subcapCheck(st, "pc", -100)).toEqual({ ok: true });
    expect(subcapCheck(st, "parts", 99999)).toEqual({ ok: true });
  });

  it("小物だけを広告しているキャンペーンは小物、それ以外は PC", async () => {
    const g = await campaignGroups();
    expect(g.get("94101")).toBe("pc");
    expect(g.get("94102")).toBe("parts");
    const st = await subcapStatus();
    expect(st.parts.used).toBeGreaterThanOrEqual(300);
  });

  it("決めるのは人。100円以上・全体の上限以下の整数", async () => {
    expect(await setSubcap(owner, "other", 1000)).toMatchObject({ ok: false });
    expect(await setSubcap(owner, "pc", "50")).toMatchObject({ ok: false });
    expect(await setSubcap(owner, "pc", 2_000_000)).toMatchObject({ ok: false });
    await setBudgetCap(owner, 500_000);
    expect(await setSubcap(owner, "pc", 600_000)).toMatchObject({ ok: false, message: expect.stringContaining("全体の1日の上限") });
    await setBudgetCap(owner, 1_000_000);
  });

  it("PC の上限を超える予算の引き上げは反映しない（小物の残りは使わない）", async () => {
    const st = await subcapStatus();
    expect(await setSubcap(owner, "pc", st.pc.used + 300)).toMatchObject({ ok: true });
    const [p] = (
      await getPool().query<{ id: number }>(
        `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES ('budget', 'sp', '94101', 1000, 1600, 'テスト') RETURNING id`,
      )
    ).rows;
    expect(await approveProposal(owner, Number(p.id), config, noFetch)).toMatchObject({ ok: false, message: expect.stringContaining("PCの1日の上限") });
  });
});
