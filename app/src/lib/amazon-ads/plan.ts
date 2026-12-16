import "server-only";
import { callClaude, claudeReady } from "@/lib/ai/claude";
import { extractJson, numbersFromInput } from "@/lib/ai/claude-calc";
import { adsConfigFromEnv, type AdsConfig } from "@/lib/amazon-ads/calc";
import type { Fetch } from "@/lib/amazon-ads/client";
import { recommendKeywords, saveSpDrafts } from "@/lib/amazon-ads/create";
import { budgetCapStatus } from "@/lib/amazon-ads/cap";
import { maxCpc, parsePlanAnswer, PLAN_PROMPT, planInputJson, planNames, planNumbers, splitBudget, type PlanInput } from "@/lib/amazon-ads/plan-calc";
import { targetAcosForSkus } from "@/lib/amazon-ads/proposals";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";

// 新しい広告の設定を Claude に考えてもらい、SP のオートとマニュアルの下書きを作る（仕様書 F14）。
//   ・Claude に送るのは出品の機種名・ASIN・おすすめキーワード・売れた検索語句・目標の ACOS だけ（個人情報なし。窓口で伏せ字の確認も通す）
//   ・Claude が決めるのは言葉（呼び名・キーワード・一致の種類・考えの説明）。入札はプログラムが計算する（ルール5）
//   ・1日の予算は代表が決めた2つの合計を、マニュアル 6割・オート 4割に分ける。広告の1日の上限を超えるなら作らない（ルール4）
//   ・作るのは下書きまで。Amazon に作るのは代表が「承認して作成」を押したとき（ルール4）

export type PlanResult = { ok: true; message: string; draftIds: number[] } | { ok: false; message: string };

export async function planWithClaude(
  userId: number,
  listingIds: number[],
  totalBudget: number,
  deps: { config?: AdsConfig | null; f?: Fetch; claudeFetch?: typeof fetch; env?: Record<string, string | undefined>; now?: Date } = {},
): Promise<PlanResult> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  if (!claudeReady(env)) return { ok: false, message: "この環境では Claude API を使えません（本番だけ）。" };
  const split = splitBudget(totalBudget);
  if (!split) return { ok: false, message: "2つ合わせた1日の予算は 200円以上の整数にしてください。" };
  // 広告の1日の上限（ルール4）：配信中の合計と、まだ作っていない下書きの予算を足しても超えないこと
  const cs = await budgetCapStatus();
  if (cs.cap !== null && cs.used + cs.drafts + split.manual + split.auto > cs.cap) {
    const room = Math.max(0, cs.cap - cs.used - cs.drafts);
    return {
      ok: false,
      message: `広告の1日の上限 ${cs.cap.toLocaleString("ja-JP")}円を超えます（配信中 ${cs.used.toLocaleString("ja-JP")}円・承認待ちの下書き ${cs.drafts.toLocaleString("ja-JP")}円。残り ${room.toLocaleString("ja-JP")}円）。`,
    };
  }
  const listings = await query<{ id: number; sku_id: number; code: string; name: string; asin: string; fulfillment: string }>(
    `SELECT l.id::int AS id, l.sku_id::int AS sku_id, s.code, s.name, l.asin, l.fulfillment
       FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id WHERE l.id = ANY($1::bigint[]) AND l.active`,
    [listingIds],
  );
  if (listings.length === 0 || listings.length !== new Set(listingIds).size) return { ok: false, message: "見つからないか、使っていない出品があります。" };
  const ordered = listingIds.map((id) => listings.find((l) => l.id === id)!).filter(Boolean);

  // Amazon のおすすめキーワード（取れなくても、売れた検索語句と Claude の案で進める）
  const rec = await recommendKeywords(userId, listingIds, deps.config === undefined ? adsConfigFromEnv() : deps.config, deps.f ?? fetch);
  const recs = rec.ok ? rec.keywords : [];
  // 今までの広告で注文につながった検索語句（いちばん新しい14日の集計。ASIN は除く）
  const proven = await query<{ term: string; orders: number; clicks: number }>(
    `SELECT search_term AS term, sum(orders)::int AS orders, sum(clicks)::int AS clicks
       FROM core.ad_search_term_stats
      WHERE ad_product = 'sp' AND period_end = (SELECT max(period_end) FROM core.ad_search_term_stats WHERE ad_product = 'sp')
        AND search_term !~* '^b0[0-9a-z]{8}$'
      GROUP BY search_term HAVING sum(orders) > 0 ORDER BY sum(orders) DESC, sum(clicks) DESC LIMIT 20`,
  );
  const { targetPct } = await targetAcosForSkus([...new Set(ordered.map((l) => l.sku_id))], now);
  // 1クリックの上限に使う、SP の直近30日の実績（アカウント全体）
  const [stats] = await query<{ clicks: number; orders: number; sales: number }>(
    `SELECT coalesce(sum(d.clicks), 0)::int AS clicks, coalesce(sum(d.orders), 0)::int AS orders, coalesce(sum(d.sales), 0)::bigint AS sales
       FROM core.ad_campaign_daily d JOIN core.ad_campaigns c ON c.campaign_id = d.campaign_id
      WHERE c.ad_product = 'sp' AND d.metric_date >= $1::date - 30`,
    [todayJst(now)],
  );
  const cap = maxCpc({ clicks: stats.clicks, orders: stats.orders, sales: Number(stats.sales) }, targetPct);

  const input: PlanInput = {
    products: ordered.map((l) => ({ sku: l.code, name: l.name, asin: l.asin, fulfillment: l.fulfillment })),
    amazonKeywords: recs,
    provenSearchTerms: proven,
    targetAcosPct: targetPct,
  };
  const inputJson = planInputJson(input);
  const r = await callClaude({ purpose: "ads_campaign_plan", prompt: PLAN_PROMPT, input: inputJson, maxTokens: 2500, actor: { kind: "user", userId } }, deps.claudeFetch ?? fetch, env);
  if (!r.ok) return { ok: false, message: `Claude に考えてもらえませんでした：${r.error}` };
  const answer = parsePlanAnswer(extractJson(r.text), input);
  if (!answer) return { ok: false, message: "Claude の答えの形が読めませんでした。もう一度押すか、自分で入れてください。" };
  // 考えの説明に、入力にない数字が出ていたら使わない（ルール5）
  const note = answer.note && numbersFromInput(answer.note, inputJson) ? answer.note : null;

  const nums = planNumbers(answer.keywords, recs, cap);
  const names = planNames(answer.label, todayJst(now).slice(0, 7));
  const capText = cap === null ? "1クリックの上限：実績が少ないので付けていません" : `1クリックの上限：${cap}円（直近30日の平均の注文額 × 注文率 × 目標の ACOS）`;
  const saved = await saveSpDrafts(userId, [
    { targeting: "auto", name: names.auto, listingId: listingIds[0], listingIds, dailyBudget: split.auto, defaultBid: nums.defaultBid, keywords: [], aiNote: note, aiCallId: r.aiCallId },
    { targeting: "manual", name: names.manual, listingId: listingIds[0], listingIds, dailyBudget: split.manual, defaultBid: nums.defaultBid, keywords: nums.keywords, aiNote: note, aiCallId: r.aiCallId },
  ]);
  if (!saved.ok) return saved;
  return {
    ok: true,
    draftIds: saved.ids,
    message: `Claude の案で下書きを2つ作りました（キーワード ${nums.keywords.length}個）。入札 ${nums.defaultBid}円はプログラムで計算し（${capText}）、1日の予算はマニュアル ${split.manual}円・オート ${split.auto}円に分けました。中身を確かめて「承認して作成」を押すと Amazon に作ります。`,
  };
}
