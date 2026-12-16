// 広告の1日の上限（テスト用 DB。名前・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { budgetCapStatus, capCheck, clipBudgetIncreases, setBudgetCap } from "@/lib/amazon-ads/cap";
import { createFromDraft, saveDraft } from "@/lib/amazon-ads/create";
import { approveProposal } from "@/lib/amazon-ads/proposals";
import { adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { getPool, query } from "@/lib/db";

const config = adsConfigFromEnv({ ADS_CLIENT_ID: "amzn1.application-oa2-client.test", ADS_CLIENT_SECRET: "cs", ADS_TOKEN_KEY: Buffer.alloc(32, 7).toString("base64") })!;
const noFetch = (async () => {
  throw new Error("上限で止まるはずなので、広告 API は呼ばない");
}) as unknown as typeof fetch;
let owner = 0;
let listing = 0;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  listing = (await query<{ id: number }>("SELECT id::int AS id FROM core.amazon_listings WHERE seller_sku = 'ZB-G5060-R5-FBA'"))[0].id;
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('94001', 'sp', 'テスト 上限', 'ENABLED', 1000, now()) ON CONFLICT DO NOTHING`);
});
afterAll(async () => {
  // 上限は消せないので、ほかのテストに効かない大きな額にしておく
  await setBudgetCap(owner, 1_000_000);
  await getPool().end();
});

describe("広告の1日の上限", () => {
  it("決めるのは人。100〜1,000,000円の整数。超えるかの確かめ", async () => {
    expect(capCheck(null, 99999, 1)).toEqual({ ok: true });
    expect(capCheck(3000, 2500, 500)).toEqual({ ok: true });
    expect(capCheck(3000, 2500, 600)).toMatchObject({ ok: false, message: expect.stringContaining("3,000円を超えます") });
    expect(capCheck(3000, 5000, -100)).toEqual({ ok: true }); // 下げるのはよい
    expect(await setBudgetCap(owner, "50")).toMatchObject({ ok: false });
    expect(await setBudgetCap(owner, "abc")).toMatchObject({ ok: false });
  });

  it("予算を上げる案は残りまで（100円単位）。残りがなければ出さない。下げる案はそのまま", () => {
    const c = (cur: number, prop: number) => ({ kind: "budget", currentValue: cur, proposedValue: prop, reason: "理由", basis: {} });
    const out = clipBudgetIncreases([c(1000, 1500), c(2000, 1500), c(1000, 1300), { ...c(0, 0), kind: "bid" }], 3000, 450);
    // 後ろから：1000→1300 は 300円（残り 150）→ 1000→1500 は 100円まで → 1100
    expect(out.map((x) => [x.kind, x.currentValue, x.proposedValue])).toEqual([
      ["budget", 1000, 1100],
      ["budget", 2000, 1500],
      ["budget", 1000, 1300],
      ["bid", 0, 0],
    ]);
    expect(out[0].reason).toContain("3,000円の残りまで");
    expect(clipBudgetIncreases([c(1000, 1500)], 3000, 50)).toEqual([]);
    expect(clipBudgetIncreases([c(1000, 1500)], 3000, -200)).toEqual([]);
  });

  it("上限を超える新しい広告は作らない。予算の引き上げも反映しない", async () => {
    const before = await budgetCapStatus();
    expect(await setBudgetCap(owner, before.used + 500)).toMatchObject({ ok: true });
    const st = await budgetCapStatus();
    expect(st).toMatchObject({ cap: before.used + 500, room: 500 });
    const d = (await saveDraft(owner, { targeting: "auto", name: "テスト 上限超え", listingId: listing, dailyBudget: 600, defaultBid: 40, keywords: [] })) as { id: number };
    expect(await createFromDraft(owner, d.id, config, noFetch)).toMatchObject({ ok: false, message: expect.stringContaining("上限") });
    const db = getPool();
    const [p] = (
      await db.query<{ id: number }>(
        `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES ('budget', 'sp', '94001', 1000, 1600, 'テスト') RETURNING id`,
      )
    ).rows;
    expect(await approveProposal(owner, Number(p.id), config, noFetch)).toMatchObject({ ok: false, message: expect.stringContaining("上限") });
  });
});
