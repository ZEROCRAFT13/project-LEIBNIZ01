// 自社商品と想定敵の広告の下書き（テスト用 DB。ASIN・名前は作ったダミー）
import { afterAll, beforeAll, expect, it } from "vitest";
import { createFocusDrafts } from "@/lib/amazon-ads/focus";
import { listRivals, addRival, removeRival } from "@/lib/amazon-ads/rivals";
import { recommendProductTargets } from "@/lib/amazon-ads/create";
import { getPool, query, withActor } from "@/lib/db";

let owner = 0;
const ids: number[] = [];
const drafts = (purpose: string) =>
  query<{ targeting: string; daily_budget: number; default_bid: number; targets: string[]; kw: number }>(
    `SELECT targeting, daily_budget, default_bid, ARRAY(SELECT x->>'id' FROM jsonb_array_elements(sp_targets) x) AS targets, jsonb_array_length(keywords) AS kw FROM core.ad_campaign_drafts WHERE purpose = $1 ORDER BY targeting`,
    [purpose],
  );
const kw = [{ keyword: "LUXARC", matchType: "PHRASE" as const, bid: null }];

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await withActor({ kind: "user", userId: owner }, async (c) => {
    await c.query("UPDATE core.amazon_listings SET active = false");
    for (const [i, kind] of ["pc", "pc", "parts"].entries()) {
      const k = (await c.query<{ id: number }>("INSERT INTO core.skus (code, name, kind) VALUES ($1, $1, $2) RETURNING id", [`ZB-T-FC${i}`, kind])).rows[0].id;
      ids.push((await c.query<{ id: number }>("INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', $2, $3) RETURNING id::int AS id", [k, `ZB-T-FC${i}`, `B0TESTFC0${i}`])).rows[0].id);
    }
    await c.query("INSERT INTO core.ad_budget_cap (id, daily_cap, set_by) VALUES (1, 100000, $1) ON CONFLICT (id) DO UPDATE SET daily_cap = 100000", [owner]);
  });
});
afterAll(async () => {
  await getPool().end();
});

it("自社商品：同じ種類の全出品を狙う商品の下書きと、名前のキーワードの下書きに予算を分ける。二重には作らない", async () => {
  const d = { purpose: "own" as const, listingIds: ids.slice(0, 2), totalBudget: 500, bid: 30, keywords: kw };
  expect(await createFocusDrafts(owner, d)).toMatchObject({ ok: true });
  const got = await drafts("own");
  expect(got.map((x) => [x.targeting, x.targets, x.kw, x.default_bid])).toEqual([["manual", [], 1, 30], ["product", ["B0TESTFC00", "B0TESTFC01"], 0, 30]]);
  expect(got.reduce((a, x) => a + x.daily_budget, 0)).toBe(500);
  expect(await createFocusDrafts(owner, d)).toMatchObject({ ok: false, message: expect.stringContaining("もうあります") });
});

it("広告の1日の上限を超える・PC と小物を混ぜる下書きは作らない", async () => {
  expect(await createFocusDrafts(owner, { purpose: "own", listingIds: [ids[2]], totalBudget: 200_000, bid: 30, keywords: kw })).toMatchObject({ ok: false, message: expect.stringContaining("上限") });
  expect((await createFocusDrafts(owner, { purpose: "own", listingIds: [ids[2]], totalBudget: 50, bid: 30, keywords: kw })).ok).toBe(false);
  expect((await createFocusDrafts(owner, { purpose: "rival", listingIds: [ids[0]], totalBudget: 500, bid: 50 })).message).toContain("想定敵を登録");
});

it("想定敵：当てる相手だけを狙い、当てない相手は候補に出さない。自社の出品と二重の登録は断る", async () => {
  const r = { scope: "all", label: "", kind: "asin" as const };
  expect(await addRival(owner, { ...r, stance: "target", value: "B0ZZRIVAL1" })).toMatchObject({ ok: true });
  expect(await addRival(owner, { ...r, stance: "avoid", value: "B0ZZAVOID1" })).toMatchObject({ ok: true });
  expect(await addRival(owner, { ...r, stance: "avoid", value: "B0ZZRIVAL1" })).toMatchObject({ ok: false });
  expect(await addRival(owner, { ...r, stance: "target", value: "B0TESTFC00" })).toMatchObject({ ok: false });
  expect(await createFocusDrafts(owner, { purpose: "rival", listingIds: [ids[0], ids[1]], totalBudget: 500, bid: 50 })).toMatchObject({ ok: true });
  // ブランドの登録がないので、キーワードの下書きは作らず、予算は全部商品に
  expect(await drafts("rival")).toEqual([{ targeting: "product", daily_budget: 500, default_bid: 50, targets: ["B0ZZRIVAL1"], kw: 0 }]);
  expect(await createFocusDrafts(owner, { purpose: "rival", listingIds: [ids[0], ids[2]], totalBudget: 500, bid: 50 })).toMatchObject({ ok: false });
  const [t] = (await listRivals()).filter((x) => x.stance === "target");
  expect(await removeRival(owner, t.id)).toMatchObject({ ok: true });
  expect((await listRivals()).map((x) => x.value)).toEqual(["B0ZZAVOID1"]);
  expect((await recommendProductTargets(owner, [ids[0]], null)).ok).toBe(true);
});
