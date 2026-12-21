// セールの登録・承認・始まり・終わり（テスト用 DB。名前・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { activeSalePcts, approveSale, listSales, registerSale, saleDaySet, saleTransitionDue, stepSales } from "@/lib/amazon-ads/sale";
import { getPool, query } from "@/lib/db";

let owner = 0;
beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('98701', 'sp', 'テスト セール', 'ENABLED', 1000, now()) ON CONFLICT DO NOTHING`);
});
afterAll(async () => {
  await getPool().end();
});

describe("セール", () => {
  const starts = new Date("2030-01-10T00:00:00Z");
  const ends = new Date("2030-01-12T00:00:00Z");
  it("登録 → 承認で、予算の上乗せの案と至急の ToDo ができる。自動の処理は承認できない", async () => {
    expect((await registerSale(owner, { name: "テスト 冬セール", campaignIds: ["98701"], startsAt: starts, endsAt: ends, bidPct: 130, budgetAdd: 500 })).ok).toBe(true);
    const s = (await listSales()).find((x) => x.name === "テスト 冬セール")!;
    expect(s.status).toBe("registered");
    const db = getPool();
    await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
    await expect(db.query(`UPDATE core.ad_sales SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, [s.id, owner])).rejects.toThrow("人だけ");
    const r = await approveSale(owner, s.id, new Date("2030-01-01T00:00:00Z"));
    expect(r.ok).toBe(true);
    expect(await query(`SELECT current_value, proposed_value, basis->>'phase' AS phase FROM core.ad_change_proposals WHERE campaign_id = '98701' AND status = 'proposed'`)).toEqual([
      { current_value: 1000, proposed_value: 1500, phase: "up" },
    ]);
    expect(await query(`SELECT count(*)::int AS n FROM core.tasks WHERE source_ref = $1`, [`ads-sale:${s.id}:up`])).toEqual([{ n: 1 }]);
  });

  it("期間に入ると始まり、倍率が掛かる。終わると戻す案。セールの日は印が付く", async () => {
    const s = (await listSales()).find((x) => x.name === "テスト 冬セール")!;
    expect((await activeSalePcts(new Date("2030-01-11T00:00:00Z"))).get("98701")).toEqual({ pct: 130, name: "テスト 冬セール" });
    expect((await activeSalePcts(new Date("2030-01-13T00:00:00Z"))).get("98701")).toBeUndefined();
    expect(await saleTransitionDue(new Date("2030-01-10T00:01:00Z"))).toBe(true); // 5分ごとの見張りが、毎時を待たずに動かす
    expect((await stepSales(new Date("2030-01-10T01:00:00Z"))).started).toBe(1);
    // 上乗せをまだ承認していないので、始まったときに至急の ToDo（スマホへも知らせる）
    expect(await query(`SELECT count(*)::int AS n FROM core.tasks WHERE source_ref = $1 AND title LIKE '【至急】%'`, [`ads-sale:${s.id}:start`])).toEqual([{ n: 1 }]);
    expect((await stepSales(new Date("2030-01-12T01:00:00Z"))).ended).toBe(1);
    expect((await listSales()).find((x) => x.id === s.id)!.status).toBe("ended");
    // 上乗せを承認しないまま終わったので、上乗せの案は古くなり、戻す案は作らない
    expect(await query(`SELECT basis->>'phase' AS phase, status FROM core.ad_change_proposals WHERE campaign_id = '98701' ORDER BY id`)).toEqual([{ phase: "up", status: "expired" }]);
    const days = await saleDaySet();
    expect(days.has("98701\u00002030-01-10")).toBe(true);
    expect(days.has("98701\u00002030-01-11")).toBe(true);
  });
});
