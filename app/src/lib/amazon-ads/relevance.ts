import "server-only";
import { callClaude, claudeReady } from "@/lib/ai/claude";
import { extractJson, numbersFromInput } from "@/lib/ai/claude-calc";
import type { Prompt } from "@/lib/ai/jobs";
import { isComponentOnlyTerm, partModelTokens } from "@/lib/amazon-ads/judge-calc";
import { seriesKeysOfSkus } from "@/lib/amazon-ads/policy";
import { RELEVANCE, autoReady, isProtectedTerm, parseRelevance, termNorm, weeklyRelevanceRate, type RateWeek } from "@/lib/amazon-ads/relevance-calc";
import { weekStart } from "@/lib/amazon-ads/policy-calc";
import { rivalBrandWords } from "@/lib/amazon-ads/focus-proposals";
import { brandName } from "@/lib/brand";
import { query, withActor } from "@/lib/db";
import { todayJst } from "@/lib/format";

// 検索語句の関連性の仕分け（広告運用 追加設計書 4章）。1日1回、広告の変更案を作る前に動く。
//   ・クリック3回以上・注文0件で、まだ仕分けていない検索語句（PC の広告）を、シリーズごとの商品情報と一緒に Claude に渡す
//   ・答えは覚えておく（core.ad_term_relevance）。「関係ない」は、変更案を作るときに除外の案になる（proposals.ts。承認して反映）
//   ・守る語句・部品の名前だけの語句（別の決まりで除外）・ASIN は送らない。鍵がない環境では何もしない

export const RELEVANCE_PROMPT: Prompt = {
  name: "ads_term_relevance",
  version: 1,
  body: `あなたは、Amazon.co.jp でゲーミングPC（完成品のデスクトップ）を売る会社の、広告の検索語句の仕分け係です。
入力は、シリーズ（商品のまとまり）ごとの商品情報（シリーズ名・機種名）と、そのシリーズの広告で表示・クリックされた検索語句です。
それぞれの語句を、そのシリーズの商品を買いたい人の検索として
- "related"：関係ある（このPCを買う人が検索しそう）
- "unrelated"：関係ない（明らかに別の商品・目的。例：ノートPC、中古、部品の修理、ゲーム機本体、ソフトだけ）
- "unsure"：判断できない
のどれかに仕分けてください。迷ったら "unsure" にしてください。
"unrelated" のときは、理由を短い日本語（40文字まで）で書いてください。数字は入力にあるものだけを使ってください。
答えは次の JSON だけにしてください：
{"terms":[{"id":<入力の id>,"verdict":"related|unrelated|unsure","reason":"…"}]}`,
};

export type RelevanceResult = { ran: boolean; reason?: string; sent?: number; unrelated?: number; dropped?: number; error?: string };

export async function classifyTermsIfDue(now: Date = new Date(), opts: { force?: boolean; f?: typeof fetch; env?: Record<string, string | undefined> } = {}): Promise<RelevanceResult> {
  const env = opts.env ?? process.env;
  if (!claudeReady(env)) return { ran: false, reason: "Claude API の鍵がない環境" };
  const today = todayJst(now);
  if (!opts.force) {
    const [r] = await query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'ads_relevance_on'`);
    if (r?.v === today) return { ran: false, reason: "きょうはもう仕分けた" };
  }
  // キャンペーン → シリーズ（広告している機種の最初の1つ）と、シリーズの商品情報
  const [camps, keyOfSku, done, parts] = await Promise.all([
    query<{ campaign_id: string; skus: { id: number; name: string; kind: string }[] | null }>(
      `SELECT c.campaign_id,
              (SELECT json_agg(DISTINCT jsonb_build_object('id', k.id, 'name', k.name, 'kind', k.kind))
                 FROM core.ad_ads a JOIN core.amazon_listings l ON l.asin = ANY(a.asins) JOIN core.skus k ON k.id = l.sku_id
                WHERE a.campaign_id = c.campaign_id AND a.state <> 'ARCHIVED') AS skus
         FROM core.ad_campaigns c WHERE upper(c.state) = 'ENABLED'`,
    ),
    seriesKeysOfSkus(),
    query<{ series_key: string; term_norm: string }>(`SELECT series_key, term_norm FROM core.ad_term_relevance`),
    query<{ name: string; model_no: string }>(`SELECT name, model_no FROM core.part_models WHERE active AND category IN ('cpu', 'gpu')`),
  ]);
  const seriesNames = new Map(
    (await query<{ key: string; name: string }>(`SELECT 'series:' || id AS key, name FROM core.listing_series`)).map((r) => [r.key, r.name]),
  );
  const campSeries = new Map<string, { key: string; products: string[] }>();
  for (const c of camps) {
    const skus = (c.skus ?? []).filter((k) => k.kind === "pc");
    if (skus.length === 0) continue; // PC の広告だけ
    const key = keyOfSku.get(skus.sort((a, b) => a.id - b.id)[0].id);
    if (key) campSeries.set(c.campaign_id, { key, products: skus.map((k) => k.name).slice(0, 10) });
  }
  const seen = new Set(done.map((d) => `${d.series_key}\u0000${d.term_norm}`));
  const tokens = partModelTokens(parts.flatMap((p) => [p.name, p.model_no]));
  // 「当てる相手」に登録したブランド名の検索は、狙いどおりなので仕分けに出さない
  const protect = [brandName(), ...seriesNames.values(), ...(await rivalBrandWords())];
  const terms = await query<{ campaign_id: string; search_term: string; clicks: number }>(
    `SELECT campaign_id, search_term, sum(clicks)::int AS clicks FROM core.ad_search_term_daily
      WHERE metric_date >= $1::date - 90 GROUP BY campaign_id, search_term HAVING sum(clicks) >= $2 AND sum(orders) = 0
     UNION ALL
     SELECT campaign_id, search_term, sum(clicks)::int FROM core.ad_search_term_stats
      WHERE NOT EXISTS (SELECT 1 FROM core.ad_search_term_daily) GROUP BY campaign_id, search_term HAVING sum(clicks) >= $2 AND sum(orders) = 0
     ORDER BY clicks DESC`,
    [today, RELEVANCE.minClicks],
  );
  type Item = { id: number; term: string; seriesKey: string };
  const items: Item[] = [];
  const picked = new Set<string>();
  for (const t of terms) {
    const cs = campSeries.get(t.campaign_id);
    if (!cs) continue;
    const n = termNorm(t.search_term);
    const k = `${cs.key}\u0000${n}`;
    if (seen.has(k) || picked.has(k) || /^b0[0-9a-z]{8}$/i.test(n) || isProtectedTerm(n, protect) || isComponentOnlyTerm(n, tokens, protect)) continue;
    picked.add(k);
    items.push({ id: items.length + 1, term: n, seriesKey: cs.key });
    if (items.length >= RELEVANCE.maxTermsPerRun) break;
  }
  const markDone = () =>
    withActor({ kind: "system" }, (c) =>
      c.query(
        `INSERT INTO core.settings (key, value, description) VALUES ('ads_relevance_on', to_jsonb($1::text), '検索語句の関連性を最後に仕分けた日')
         ON CONFLICT (key) DO UPDATE SET value = to_jsonb($1::text)`,
        [today],
      ),
    );
  if (items.length === 0) {
    await markDone();
    return { ran: true, sent: 0, unrelated: 0 };
  }
  const series = [...new Set(items.map((i) => i.seriesKey))].map((key) => ({
    key,
    name: seriesNames.get(key) ?? [...campSeries.values()].find((c) => c.key === key)?.products[0] ?? key,
    products: [...new Set([...campSeries.values()].filter((c) => c.key === key).flatMap((c) => c.products))].slice(0, 10),
    terms: items.filter((i) => i.seriesKey === key).map((i) => ({ id: i.id, term: i.term })),
  }));
  const input = JSON.stringify({ series });
  const r = await callClaude({ purpose: "ads_term_relevance", prompt: RELEVANCE_PROMPT, input, maxTokens: 8000 }, opts.f ?? fetch, env);
  if (!r.ok) return { ran: true, error: r.error };
  const v = parseRelevance(extractJson(r.text), items, protect, (s) => numbersFromInput(s, input));
  let unrelated = 0;
  await withActor({ kind: "ai" }, async (c) => {
    for (const it of items) {
      const x = v.verdicts.get(it.id);
      if (!x) continue; // 答えのなかった語句は、次の日にもう一度
      if (x.verdict === "unrelated") unrelated += 1;
      await c.query(
        `INSERT INTO core.ad_term_relevance (series_key, term_norm, verdict, reason, ai_call_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (series_key, term_norm) DO NOTHING`,
        [it.seriesKey, it.term, x.verdict, x.reason, r.aiCallId],
      );
    }
  });
  await markDone();
  return { ran: true, sent: items.length, unrelated, dropped: v.dropped };
}

/** 「関係ない」と仕分けた語句（シリーズ → 語句 → 理由） */
export async function unrelatedTerms(): Promise<Map<string, string>> {
  const rows = await query<{ series_key: string; term_norm: string; reason: string }>(`SELECT series_key, term_norm, reason FROM core.ad_term_relevance WHERE verdict = 'unrelated'`);
  return new Map(rows.map((r) => [`${r.series_key}\u0000${r.term_norm}`, r.reason]));
}

/** 関連性の除外の案の、週ごとの承認した割合（直近12週。追加設計書 11章）。読むだけ */
export async function relevanceApprovalWeeks(now: Date = new Date()): Promise<{ weeks: RateWeek[]; ready: boolean; streak: number }> {
  const thisWeek = weekStart(todayJst(now));
  const rows = await query<{ week: string; status: string }>(
    `SELECT to_char(date_trunc('week', (coalesce(decided_at, created_at) AT TIME ZONE 'Asia/Tokyo')), 'YYYY-MM-DD') AS week, status
       FROM core.ad_change_proposals
      WHERE kind = 'keyword_negative' AND basis ->> 'basisKind' = '関連性' AND status <> 'proposed'
        AND coalesce(decided_at, created_at) >= ($1::date - 84)::timestamp AT TIME ZONE 'Asia/Tokyo'`,
    [thisWeek],
  );
  const weeks = weeklyRelevanceRate(rows);
  return { weeks, ...autoReady(weeks, thisWeek) };
}
