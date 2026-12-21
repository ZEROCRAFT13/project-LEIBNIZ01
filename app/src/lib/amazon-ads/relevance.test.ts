// 検索語句の関連性の仕分けと、関連性での除外の案（テスト用 DB。Claude はまねる。語句・数字は作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { classifyTermsIfDue, unrelatedTerms } from "@/lib/amazon-ads/relevance";
import { getPool, query } from "@/lib/db";

const env = { ANTHROPIC_API_KEY: "sk-ant-test-dummy" };
const NOW = new Date("2026-09-10T03:00:00Z");
let sent: { series: { key: string; terms: { id: number; term: string }[] }[] } | null = null;
const fake = (async (_u: string | URL, init?: RequestInit) => {
  const body = JSON.parse(String(init?.body));
  sent = JSON.parse(body.messages[0].content);
  const terms = sent!.series.flatMap((s) => s.terms);
  const answer = { terms: terms.map((t) => ({ id: t.id, verdict: t.term.includes("ps5") ? "unrelated" : "related", reason: t.term.includes("ps5") ? "ゲーム機の周辺機器" : "" })) };
  return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(answer) }], usage: { output_tokens: 80 } }), { status: 200 });
}) as unknown as typeof fetch;

beforeAll(async () => {
  const db = getPool();
  await db.query(`SELECT set_config('app.actor_kind', 'system', false)`);
  await db.query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, targeting, synced_at) VALUES ('96001', 'sp', 'テスト 関連性', 'ENABLED', 'auto', now()) ON CONFLICT DO NOTHING`);
  await db.query(`INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ('96101', '96201', '96001', 'sp', 'ENABLED', '{B0ZBDUMMY1}') ON CONFLICT DO NOTHING`);
  const term = (t: string, clicks: number, orders = 0) =>
    db.query(
      `INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
       VALUES ('2026-09-05', 'sp', '96001', '96201', 'close-match', $1, 100, $2, $2 * 80, 0, $3, $3)`,
      [t, clicks, orders],
    );
  await term("ps5 コントローラー", 4);
  await term("ゲーミング デスクトップ 白", 5); // PC を表す言葉 → 送らない
  await term("ryzen 7 9700x", 6); // 部品の名前だけ → 別の決まりで除外するので送らない
  await term("rtx 白 静音", 2); // クリック2回 → 送らない
  await term("静音 ファン 構成", 3, 1); // 注文あり → 送らない
  await term("rgb 光る", 3);
});
afterAll(async () => {
  await getPool().end();
});

describe("関連性の仕分け", () => {
  it("クリック3回以上・注文0件で、守る語句・部品の名前だけでない語句だけを Claude に送り、答えを覚える", async () => {
    const r = await classifyTermsIfDue(NOW, { f: fake, env });
    expect(r).toMatchObject({ ran: true, unrelated: 1 });
    const mine = sent!.series.flatMap((s) => s.terms.map((t) => t.term)).filter((t) => ["ps5 コントローラー", "rgb 光る", "ゲーミング デスクトップ 白", "ryzen 7 9700x", "rtx 白 静音", "静音 ファン 構成"].includes(t));
    expect(mine.sort()).toEqual(["ps5 コントローラー", "rgb 光る"]);
    const u = await unrelatedTerms();
    expect([...u.entries()].filter(([k]) => k.endsWith("ps5 コントローラー")).map(([, v]) => v)).toEqual(["ゲーム機の周辺機器"]);
    // きょうはもう仕分けた。force でも、仕分けた語句はもう送らない
    expect((await classifyTermsIfDue(NOW, { f: fake, env })).ran).toBe(false);
    sent = null;
    const again = await classifyTermsIfDue(NOW, { f: fake, env, force: true });
    expect(again.sent ?? 0).toBe(0);
  });
  it("鍵がない環境では何もしない", async () => {
    expect(await classifyTermsIfDue(NOW, { env: {} })).toMatchObject({ ran: false });
    expect(await query(`SELECT count(*)::int AS n FROM core.ai_calls WHERE purpose = 'ads_term_relevance'`)).toEqual([{ n: 1 }]);
  });
});
