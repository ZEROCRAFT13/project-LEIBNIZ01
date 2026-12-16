// 広告の変更案への Claude の補足（テスト用 DB。Claude API はまねる。数字・名前は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addAiNotes, getAiOverall, parseNotes } from "@/lib/amazon-ads/ai-notes";
import { getPool, query } from "@/lib/db";

const env = { ANTHROPIC_API_KEY: "sk-ant-test-dummy" };
let ids: number[] = [];
let lastInput = "";
const answer = (text: string | ((input: { proposals: { id: number }[] }) => string)) =>
  (async (_: string | URL, init?: RequestInit) => {
    lastInput = JSON.parse(String(init?.body)).messages[0].content;
    const t = typeof text === "string" ? text : text(JSON.parse(lastInput));
    return new Response(JSON.stringify({ content: [{ type: "text", text: t }], usage: { output_tokens: 50 } }), { status: 200 });
  }) as unknown as typeof fetch;

beforeAll(async () => {
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('93001', 'sp', 'テスト 補足', 'ENABLED', 1000, now())`);
  const r = await db.query<{ id: number }>(
    `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES
       ('budget', 'sp', '93001', 1000, 1200, '直近7日のうち5日、予算の9割以上を使い切っています。')
     RETURNING id`,
  );
  ids = r.rows.map((x) => Number(x.id));
});
afterAll(async () => {
  await getPool().end();
});

describe("Claude の補足", () => {
  it("答えの確かめ方：知らない id・長すぎ・入力にない数字は捨てる", () => {
    const input = '{"proposals":[{"id":5,"change":"1日の予算 1,000円 → 1,200円"}],"cost14":12000}';
    const v = parseNotes(
      { notes: [{ id: 5, note: "予算切れが多く、1,200円に上げる価値があります。" }, { id: 6, note: "知らない案" }, { id: 5, note: "二つ目" }], overall: ["予算を3,000円にしましょう", "検索語句の偏りに注意"] },
      new Set([5]),
      input,
    );
    expect(v).toEqual({ notes: [{ id: 5, note: "予算切れが多く、1,200円に上げる価値があります。" }], overall: ["検索語句の偏りに注意"], dropped: 3 });
  });

  it("鍵がなければ何もしない", async () => {
    expect(await addAiNotes(false, answer("{}"), {})).toEqual({ ran: false, reason: "Claude API の鍵がない環境" });
  });

  it("承認待ちの案と実績を送り、補足と全体の気づきを残す。補足のある案には付け直さない", async () => {
    // ほかのテストの承認待ちの案も一緒に送られるので、送られた案ぜんぶに補足を返す
    const note = "予算切れが多い日が続いています。在庫が足りるか確かめてから承認してください。";
    const r = await addAiNotes(false, answer((inp) => JSON.stringify({ notes: inp.proposals.map((p) => ({ id: p.id, note })), overall: ["「テスト 補足」以外の広告は動きが少ないです。"] })), env);
    expect(r).toMatchObject({ ran: true, ok: true, overall: 1 });
    expect(lastInput).toContain("テスト 補足");
    expect(lastInput).toContain("1日の予算 1,000円 → 1,200円");
    expect(await query(`SELECT ai_note FROM core.ad_change_proposals WHERE id = $1`, [ids[0]])).toEqual([{ ai_note: "予算切れが多い日が続いています。在庫が足りるか確かめてから承認してください。" }]);
    expect((await getAiOverall())?.items).toEqual(["「テスト 補足」以外の広告は動きが少ないです。"]);
    expect(await addAiNotes(false, answer("{}"), env)).toMatchObject({ ran: false });
  });
});
