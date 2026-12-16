import "server-only";
import { callClaude, claudeReady } from "@/lib/ai/claude";
import { extractJson, numbersFromInput } from "@/lib/ai/claude-calc";
import type { Prompt } from "@/lib/ai/jobs";
import { AD_PRODUCT_LABEL, type AdProduct } from "@/lib/amazon-ads/calc";
import { proposalChangeText } from "@/lib/amazon-ads/proposal-calc";
import { getTargetRatioPct, listOpenProposals } from "@/lib/amazon-ads/proposals";
import { query, withActor } from "@/lib/db";

// 広告の変更案に、Claude の補足（理由の説明・気をつける点・決まりでは出せない提案）を添える（仕様書 F14）。
//   ・送るのは広告の数字・キャンペーン名・検索語句だけ（個人情報はない）。それでも Claude の窓口で伏せ字の確認を通す
//   ・数字は計算させない：補足に入力にない数字が出ていたら、その補足は使わない（ルール5）
//   ・補足は判断の参考で、反映は代表の承認だけ（ルール4）

export const ADS_NOTES_PROMPT: Prompt = {
  name: "ads_proposal_notes",
  version: 1,
  body: `あなたは、Amazon.co.jp で自作PCを組み立てて売る小さな会社の、広告担当の補佐です。
入力は JSON です。proposals はプログラムが決まりで作った広告の変更案、campaigns はキャンペーンの直近14日の実績、searchTerms は検索語句の直近14日の実績（広告費の多い順）です。
金額は円、ACOS は %（広告費 ÷ 広告経由の売上）です。目標の ACOS は損益分岐の ACOS × targetAcosRatioPct（%）です。

すること：
1. proposals の各案に、代表が承認するか決めやすくなる補足を、日本語で1〜2文（120字以内）書く。背景、気をつける点、見送ったほうがよい場合はその理由。
2. 全体を見て、決まりでは出せない気づきや提案を3つまで（各100字以内）書く。例：狙うとよさそうな言葉、機種の見せ方、予算の配分の偏り。

決まり：
- 数字を新しく計算しない。使ってよい数字は入力にあるものだけで、そのまま書く。
- 新しい金額・入札額・予算額を提案しない（数字の案はプログラムが出す）。
- 入力にない事実を作らない。分からないことは書かない。
- 答えは次の JSON だけ。前後に説明を書かない。
{"notes":[{"id":案のid,"note":"補足"}],"overall":["気づき"]}`,
};

const MAX_NOTE = 200;
const MAX_OVERALL = 160;

export type AiNotesResult = { ran: false; reason: string } | { ran: true; ok: boolean; notes: number; overall: number; dropped: number; error?: string };

/** 承認待ちの案に補足を付ける。補足のない案がなければ何もしない */
export async function addAiNotes(force = false, f: typeof fetch = fetch, env: Record<string, string | undefined> = process.env): Promise<AiNotesResult> {
  if (!claudeReady(env)) return { ran: false, reason: "Claude API の鍵がない環境" };
  const open = (await listOpenProposals()).filter((p) => p.status === "proposed");
  if (open.length === 0) return { ran: false, reason: "承認待ちの案がない" };
  if (!force && open.every((p) => p.aiNote)) return { ran: false, reason: "どの案にも補足がある" };

  const [ratio, campaigns, terms] = await Promise.all([
    getTargetRatioPct(),
    query<{ name: string; ad_product: AdProduct; targeting: string | null; state: string; daily_budget: number | null; cost: number; sales: number; orders: number }>(
      `SELECT c.name, c.ad_product, c.targeting, upper(c.state) AS state, c.daily_budget::int AS daily_budget,
              coalesce(sum(d.cost), 0)::int AS cost, coalesce(sum(d.sales), 0)::int AS sales, coalesce(sum(d.orders), 0)::int AS orders
         FROM core.ad_campaigns c
         LEFT JOIN core.ad_campaign_daily d ON d.campaign_id = c.campaign_id AND d.metric_date >= (SELECT max(metric_date) - 13 FROM core.ad_campaign_daily)
        WHERE upper(c.state) IN ('ENABLED', 'PAUSED')
        GROUP BY c.campaign_id ORDER BY cost DESC LIMIT 40`,
    ),
    query<{ search_term: string; campaign: string | null; clicks: number; cost: number; sales: number; orders: number }>(
      `SELECT t.search_term, c.name AS campaign, sum(t.clicks)::int AS clicks, sum(t.cost)::int AS cost, sum(t.sales)::int AS sales, sum(t.orders)::int AS orders
         FROM core.ad_search_term_stats t LEFT JOIN core.ad_campaigns c ON c.campaign_id = t.campaign_id
        GROUP BY t.search_term, c.name ORDER BY cost DESC LIMIT 30`,
    ),
  ]);
  const acos = (cost: number, sales: number) => (sales > 0 ? Math.round((cost * 1000) / sales) / 10 : null);
  const input = JSON.stringify({
    targetAcosRatioPct: ratio,
    proposals: open.map((p) => ({ id: p.id, adProduct: AD_PRODUCT_LABEL[p.adProduct], campaign: p.campaignName, change: proposalChangeText(p), reason: p.reason })),
    campaigns: campaigns.map((c) => ({
      name: c.name,
      adProduct: AD_PRODUCT_LABEL[c.ad_product],
      targeting: c.targeting === "auto" ? "オート" : c.targeting === "manual" ? "マニュアル" : null,
      state: c.state === "ENABLED" ? "配信中" : "停止中",
      dailyBudget: c.daily_budget,
      cost14: c.cost,
      sales14: c.sales,
      orders14: c.orders,
      acos14: acos(c.cost, c.sales),
    })),
    searchTerms: terms.map((t) => ({ term: t.search_term, campaign: t.campaign, clicks: t.clicks, cost: t.cost, sales: t.sales, orders: t.orders, acos: acos(t.cost, t.sales) })),
  });

  const r = await callClaude({ purpose: "ads_proposal_notes", prompt: ADS_NOTES_PROMPT, input, maxTokens: 4000 }, f, env);
  if (!r.ok) return { ran: true, ok: false, notes: 0, overall: 0, dropped: 0, error: r.error };
  const v = parseNotes(extractJson(r.text), new Set(open.map((p) => p.id)), input);
  await withActor({ kind: "ai" }, async (c) => {
    for (const n of v.notes)
      await c.query(`UPDATE core.ad_change_proposals SET ai_note = $2 WHERE id = $1 AND status = 'proposed'`, [n.id, n.note]);
    await c.query(
      `INSERT INTO core.settings (key, value, description) VALUES ('ads_ai_overall', $1, '広告の変更案についての Claude の気づき（最新）')
       ON CONFLICT (key) DO UPDATE SET value = $1`,
      [JSON.stringify({ items: v.overall, at: new Date().toISOString(), aiCallId: r.aiCallId })],
    );
  });
  return { ran: true, ok: true, notes: v.notes.length, overall: v.overall.length, dropped: v.dropped };
}

/** Claude の答えを確かめる：知っている案の id だけ、長さの上限、入力にない数字が出ていない */
export function parseNotes(body: unknown, ids: Set<number>, input: string): { notes: { id: number; note: string }[]; overall: string[]; dropped: number } {
  const b = (body && typeof body === "object" ? body : {}) as { notes?: unknown; overall?: unknown };
  const notes: { id: number; note: string }[] = [];
  const overall: string[] = [];
  let dropped = 0;
  const clean = (s: unknown, max: number): string | null => {
    if (typeof s !== "string") return null;
    const t = s.replace(/\s+/g, " ").trim();
    if (!t || t.length > max || !numbersFromInput(t, input)) return null;
    return t;
  };
  for (const n of Array.isArray(b.notes) ? b.notes : []) {
    const o = (n ?? {}) as { id?: unknown; note?: unknown };
    const id = typeof o.id === "number" ? o.id : Number(o.id);
    const note = clean(o.note, MAX_NOTE);
    if (!ids.has(id) || !note || notes.some((x) => x.id === id)) {
      dropped += 1;
      continue;
    }
    notes.push({ id, note });
  }
  for (const s of Array.isArray(b.overall) ? b.overall.slice(0, 3) : []) {
    const t = clean(s, MAX_OVERALL);
    if (t) overall.push(t);
    else dropped += 1;
  }
  return { notes, overall, dropped };
}

/** 画面に出す全体の気づき（最新） */
export async function getAiOverall(): Promise<{ items: string[]; at: string } | null> {
  const [r] = await query<{ v: { items?: unknown; at?: unknown } | null }>(`SELECT value AS v FROM core.settings WHERE key = 'ads_ai_overall'`);
  const items = Array.isArray(r?.v?.items) ? r.v.items.filter((x): x is string => typeof x === "string") : [];
  return items.length > 0 && typeof r?.v?.at === "string" ? { items, at: r.v.at } : null;
}
