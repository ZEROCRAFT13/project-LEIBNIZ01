// 関連性の除外の承認した割合（テスト用 DB。語句・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { relevanceApprovalWeeks } from "@/lib/amazon-ads/relevance";
import { getPool, query } from "@/lib/db";

let owner = 0;
beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, synced_at) VALUES ('96901', 'sp', 'テスト 関連性の割合', 'ENABLED', now()) ON CONFLICT DO NOTHING`);
  const add = (term: string, status: string, at: string) =>
    db.query(
      `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, keyword, match_type, reason, basis, status, decided_by, decided_at, applied_at, created_at)
       VALUES ('keyword_negative', 'sp', '96901', '96911', $1, 'EXACT', 'テスト', '{"basisKind":"関連性"}', $2, $3, $4, $5, $6)`,
      [term, status, status === "expired" ? null : owner, status === "expired" ? null : at, status === "applied" ? at : null, at],
    );
  // 2031-03-03（月）の週：承認2・却下1・期限切れ1。2031-03-10 の週（今週）：承認1
  await add("てすと 関連性 a", "applied", "2031-03-04T01:00:00Z");
  await add("てすと 関連性 b", "applied", "2031-03-09T14:00:00Z"); // 日本時間 3/9（日）23:00 → 同じ週
  await add("てすと 関連性 c", "rejected", "2031-03-05T01:00:00Z");
  await add("てすと 関連性 d", "expired", "2031-03-06T01:00:00Z");
  await add("てすと 関連性 e", "applied", "2031-03-09T15:30:00Z"); // 日本時間 3/10（月）0:30 → 次の週
});
afterAll(async () => {
  await getPool().end();
});

describe("関連性の除外の承認した割合（追加設計書 11章）", () => {
  it("日本時間の月曜はじまりの週でまとめる", async () => {
    const r = await relevanceApprovalWeeks(new Date("2031-03-12T03:00:00Z"));
    expect(r.weeks.find((w) => w.week === "2031-03-03")).toEqual({ week: "2031-03-03", approved: 2, rejected: 1, expired: 1, ratePct: 66.7 });
    expect(r.weeks.find((w) => w.week === "2031-03-10")).toMatchObject({ approved: 1, rejected: 0 });
    expect(r.ready).toBe(false);
  });
});
