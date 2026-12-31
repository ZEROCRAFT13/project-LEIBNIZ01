import "server-only";
import { adsConfigFromEnv, breakevenAcosPct, type AdProduct, type AdsConfig } from "@/lib/amazon-ads/calc";
import { budgetCapStatus, campaignGroups, capCheck, clipBudgetIncreases, subcapCheck, subcapStatus } from "@/lib/amazon-ads/cap";
import { AdsError, createTargets, updateCampaign, updateTargets, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess } from "@/lib/amazon-ads/connection";
import {
  bidProposal,
  budgetProposal,
  componentNegativeProposal,
  relevanceNegativeProposal,
  campaignUpdateBody,
  createdTargetId,
  createKeywordBody,
  createProductBody,
  harvestProposal,
  negativeProposal,
  normKeyword,
  targetBidBody,
  parseRatioPct,
  stockProposal,
  targetAcosPct,
  updateResult,
  type ProposalKind,
} from "@/lib/amazon-ads/proposal-calc";
import { cpcCap, isComponentOnlyTerm, partModelTokens, requiredClicks, windowByClicks, type DayRow } from "@/lib/amazon-ads/judge-calc";
import { campaignPurposes, focusCandidates, rivalBrandWords } from "@/lib/amazon-ads/focus-proposals";
import { isProtectedTerm } from "@/lib/amazon-ads/relevance-calc";
import { brandName } from "@/lib/brand";
import { getSeriesPolicies, seriesKeysOfSkus } from "@/lib/amazon-ads/policy";
import { unrelatedTerms } from "@/lib/amazon-ads/relevance";
import { saleDaySet } from "@/lib/amazon-ads/sale";
import { termNorm } from "@/lib/amazon-ads/relevance-calc";
import { query, withActor, type Actor } from "@/lib/db";
import { addDays } from "@/lib/fba-restock-calc";
import { todayJst } from "@/lib/format";
import { getMonthProfit } from "@/lib/gross-profit";

// 広告の変更案（仕様書 F14）。決まり（proposal-calc.ts）で案を作り、代表が承認したら広告 API で反映する。
//   ・案を作るのは1日1回（実績の読み込みのあと）と、画面の「案を作り直す」
//   ・作り直したとき、もう当てはまらない案は「古くなった」にする。中身（金額）が変わった案は作り直す
//   ・反映の前に、写してある今の設定が案を作ったときと同じか確かめる（ちがえば古くなったにして反映しない）

const SYSTEM: Actor = { kind: "system" };

export async function getTargetRatioPct(): Promise<number> {
  const [r] = await query<{ v: unknown }>(`SELECT value AS v FROM core.settings WHERE key = 'ads_target_acos_ratio_pct'`);
  return parseRatioPct(r?.v);
}

export async function setTargetRatioPct(actor: Actor, pct: number): Promise<{ ok: boolean; message: string }> {
  if (!Number.isInteger(pct) || pct < 10 || pct > 150) return { ok: false, message: "割合は 10〜150 の整数（%）で入れてください。" };
  await withActor(actor, (c) =>
    c.query(
      `INSERT INTO core.settings (key, value, description) VALUES ('ads_target_acos_ratio_pct', to_jsonb($1::int), '広告の目標 ACOS：損益分岐の ACOS に対する割合（%）')
       ON CONFLICT (key) DO UPDATE SET value = to_jsonb($1::int)`,
      [pct],
    ),
  );
  return { ok: true, message: `目標の ACOS を損益分岐の ${pct}% にしました。次に案を作るときから使います。` };
}

/** 機種ごとの損益分岐の ACOS（今月と先月の粗利・売上から）と、全体の損益分岐 */
async function breakevens(today: string): Promise<{ bySku: Map<number, number | null>; overall: number | null }> {
  const thisMonth = today.slice(0, 7);
  const prev = addDays(`${thisMonth}-01`, -1).slice(0, 7);
  const sums = new Map<number, { gross: number; revenue: number }>();
  let gross = 0;
  let revenue = 0;
  for (const m of [prev, thisMonth]) {
    const p = await getMonthProfit(m);
    for (const r of p?.rows ?? []) {
      if (r.skuId === null || r.row.gross === null) continue;
      const s = sums.get(r.skuId) ?? { gross: 0, revenue: 0 };
      s.gross += r.row.gross;
      s.revenue += r.row.revenue;
      sums.set(r.skuId, s);
      gross += r.row.gross;
      revenue += r.row.revenue;
    }
  }
  const bySku = new Map<number, number | null>();
  for (const [id, s] of sums) bySku.set(id, breakevenAcosPct(s.gross, s.revenue));
  return { bySku, overall: breakevenAcosPct(gross, revenue) };
}

/** 機種（core.skus）の目標の ACOS：損益分岐のいちばん低いもの（分からなければ全体）× 目標の割合。新しい広告の設定にも使う */
export async function targetAcosForSkus(skuIds: number[], now: Date = new Date()): Promise<{ targetPct: number | null; breakevenPct: number | null }> {
  const [ratio, be] = await Promise.all([getTargetRatioPct(), breakevens(todayJst(now))]);
  const known = skuIds.map((id) => be.bySku.get(id)).filter((x): x is number => typeof x === "number");
  const breakevenPct = known.length > 0 ? Math.min(...known) : be.overall;
  return { targetPct: targetAcosPct(breakevenPct, ratio), breakevenPct };
}

type Candidate = {
  kind: ProposalKind;
  adProduct: AdProduct;
  campaignId: string;
  currentValue: number | null;
  proposedValue: number | null;
  reason: string;
  basis: Record<string, unknown>;
  adGroupId?: string | null;
  targetId?: string | null;
  keyword?: string | null;
  matchType?: string | null;
};

export type GenerateSummary = { created: number; kept: number; expired: number };

/** 案を作り直す。当てはまらなくなった案は古くなったにする */
export async function generateProposals(actor: Actor = SYSTEM, now: Date = new Date()): Promise<GenerateSummary> {
  const today = todayJst(now);
  const from14 = addDays(today, -14);
  const from7 = addDays(today, -7);
  const [ratio, be, policies, keyOfSku] = await Promise.all([getTargetRatioPct(), breakevens(today), getSeriesPolicies(), seriesKeysOfSkus()]);
  const campaigns = await query<{
    campaign_id: string;
    ad_product: AdProduct;
    state: string;
    daily_budget: number | null;
    cost14: number;
    sales14: number;
    orders14: number;
    last7: { d: string; cost: number }[] | null;
    skus: { id: number; code: string; kind: string; price: number | null; sellable: number }[] | null;
    paused_by_stock: boolean;
  }>(
    `SELECT c.campaign_id, c.ad_product, upper(c.state) AS state, c.daily_budget::int AS daily_budget,
            coalesce(sum(d.cost) FILTER (WHERE d.metric_date >= $1), 0)::int AS cost14,
            coalesce(sum(d.sales) FILTER (WHERE d.metric_date >= $1), 0)::int AS sales14,
            coalesce(sum(d.orders) FILTER (WHERE d.metric_date >= $1), 0)::int AS orders14,
            (SELECT json_agg(json_build_object('d', x.metric_date, 'cost', x.cost)) FROM core.ad_campaign_daily x
              WHERE x.campaign_id = c.campaign_id AND x.metric_date >= $2 AND x.metric_date < $3) AS last7,
            (SELECT json_agg(DISTINCT jsonb_build_object('id', k.id, 'code', k.code, 'kind', k.kind, 'price', k.list_price, 'sellable',
                      coalesce((SELECT s.fulfillable FROM core.fba_inventory_snapshots s WHERE s.sku_id = k.id ORDER BY s.captured_at DESC LIMIT 1), 0)
                      + (SELECT count(*) FROM core.units u
                          WHERE u.sku_id = k.id AND u.status = 'ready' AND k.amazon_fulfillment IN ('fbm', 'both')
                            AND NOT EXISTS (SELECT 1 FROM core.fba_shipment_units su JOIN core.fba_shipments f ON f.id = su.shipment_id
                                             WHERE su.unit_id = u.id AND f.status <> 'cancelled')
                            AND NOT EXISTS (SELECT 1 FROM core.order_units ou WHERE ou.unit_id = u.id AND ou.unlinked_at IS NULL))))
               FROM core.ad_ads a JOIN core.amazon_listings l ON l.asin = ANY(a.asins) JOIN core.skus k ON k.id = l.sku_id
              WHERE a.campaign_id = c.campaign_id AND a.state <> 'ARCHIVED') AS skus,
            coalesce((SELECT p.kind = 'pause' FROM core.ad_change_proposals p
                       WHERE p.campaign_id = c.campaign_id AND p.kind IN ('pause', 'resume') AND p.status = 'applied'
                       ORDER BY p.applied_at DESC LIMIT 1), false) AS paused_by_stock
       FROM core.ad_campaigns c
       LEFT JOIN core.ad_campaign_daily d ON d.campaign_id = c.campaign_id AND d.metric_date >= $1 AND d.metric_date < $3
      WHERE upper(c.state) IN ('ENABLED', 'PAUSED') AND c.synced_at IS NOT NULL
      GROUP BY c.campaign_id
      ORDER BY c.campaign_id`,
    [from14, from7, today],
  );

  const cands: Candidate[] = [];
  // 要るクリック数 N と1クリックの上限（追加設計書 4章・14章）。直近90日のキャンペーンの日ごとの実績から。
  // 成約率は、まずキャンペーン（今はシリーズごとに1本）、足りなければ同じまとまり（PC／部品の出品）の全体
  const daily = await query<{ campaign_id: string; d: string; clicks: number; orders: number; cost: number; sales: number }>(
    `SELECT campaign_id, metric_date::text AS d, clicks, orders, cost::int AS cost, sales::int AS sales FROM core.ad_campaign_daily
      WHERE metric_date >= $1::date - 90 AND metric_date < $1::date`,
    [today],
  );
  // セールの日は、ふだんの判定の集計から外す（成約率が上がるため。追加設計書 7章）
  const saleDays = await saleDaySet();
  const daysOf = new Map<string, DayRow[]>();
  for (const r of daily)
    if (!saleDays.has(`${r.campaign_id}\u0000${r.d}`)) daysOf.set(r.campaign_id, [...(daysOf.get(r.campaign_id) ?? []), { date: r.d, clicks: r.clicks, orders: r.orders, cost: r.cost, sales: r.sales }]);
  const sum = (rows: DayRow[]) => rows.reduce((a, r) => ({ clicks: a.clicks + r.clicks, orders: a.orders + r.orders, sales: a.sales + r.sales }), { clicks: 0, orders: 0, sales: 0 });
  // まとまり：PC はまとめて1つ。小物は商品の種類ごと（出品台帳のシリーズ。なければ機種）に分ける（追加設計書 14章）
  const groupOf = (skus: { id: number; kind: string }[]): string =>
    skus.length > 0 && skus.every((k) => k.kind === "parts") ? `parts:${keyOfSku.get(Math.min(...skus.map((k) => k.id))) ?? "other"}` : "pc";
  const groupTotals = new Map<string, { clicks: number; orders: number; sales: number }>();
  for (const c of campaigns) {
    if (c.ad_product !== "sp") continue;
    const g = groupOf(c.skus ?? []);
    const t = sum(daysOf.get(c.campaign_id) ?? []);
    const prev = groupTotals.get(g) ?? { clicks: 0, orders: 0, sales: 0 };
    groupTotals.set(g, { clicks: prev.clicks + t.clicks, orders: prev.orders + t.orders, sales: prev.sales + t.sales });
  }

  // キャンペーンごとの目標 ACOS と、入札・キーワードの案を出してよいか（配信中で、止める案が出ていない）
  const camp: CampInfo = new Map();
  for (const c of campaigns) {
    const skus = c.skus ?? [];
    const group = groupOf(skus);
    const own = sum(daysOf.get(c.campaign_id) ?? []);
    // 小物の種類に実績が足りなければ、小物全体で（成約率は PC と混ぜない）
    const allParts = [...groupTotals.entries()].filter(([k]) => k.startsWith("parts:")).reduce((a, [, v]) => ({ clicks: a.clicks + v.clicks, orders: a.orders + v.orders, sales: a.sales + v.sales }), { clicks: 0, orders: 0, sales: 0 });
    const own0 = groupTotals.get(group) ?? null;
    const gt = group.startsWith("parts:") && !(own0 && own0.orders >= 5) ? allParts : own0;
    const need = requiredClicks(own, gt);
    // 広告している機種の損益分岐のうち、いちばん低いもの（いちばん厳しい）。機種が分からなければ全体
    const known = skus.map((s) => be.bySku.get(s.id)).filter((x): x is number => typeof x === "number");
    const breakeven = known.length > 0 ? Math.min(...known) : be.overall;
    // 決めた割合：シリーズの方針表にあればそれ、なければ全体の設定（追加設計書 5章）
    // シリーズ：広告している機種のうち id がいちばん小さいもの（関連性の仕分けと同じ決め方）
    const seriesKey = skus.length > 0 ? keyOfSku.get(Math.min(...skus.map((k) => k.id))) : undefined;
    const target = targetAcosPct(breakeven, (seriesKey ? policies.get(seriesKey)?.ratioPct : null) ?? ratio);
    const stock = stockProposal({ state: c.state, skus: skus.map((s) => ({ code: s.code, sellable: Number(s.sellable) })), pausedByStockProposal: c.paused_by_stock });
    const prices = skus.map((k) => k.price).filter((x): x is number => typeof x === "number" && x > 0);
    const price = prices.length > 0 ? Math.min(...prices) : null; // 仮の上限は、いちばん安い機種の定価から（慎重な側）
    const cap = cpcCap(own, target, { price, groupCvr: gt && gt.orders >= 5 && gt.clicks > 0 ? gt.orders / gt.clicks : null });
    const win = windowByClicks(daysOf.get(c.campaign_id) ?? [], need.n, today);
    camp.set(c.campaign_id, { target, active: c.state === "ENABLED" && !stock, skuIds: skus.map((s) => s.id), group, need: need.n, cap: cap?.cap ?? null, reached: win.reached, seriesKey: seriesKey ?? null });
    if (stock) {
      cands.push({ kind: stock.kind, adProduct: c.ad_product, campaignId: c.campaign_id, currentValue: null, proposedValue: null, reason: stock.reason, basis: stock.basis });
      continue; // 止める・再開するときは予算の案を出さない
    }
    if (c.state !== "ENABLED") continue;
    const byDay = new Map((c.last7 ?? []).map((x) => [String(x.d).slice(0, 10), Number(x.cost)]));
    const last7Costs = Array.from({ length: 7 }, (_, i) => byDay.get(addDays(from7, i)) ?? 0);
    const b = budgetProposal({
      dailyBudget: c.daily_budget,
      last7Costs,
      cost14: c.cost14,
      sales14: c.sales14,
      orders14: c.orders14,
      targetPct: target,
      breakevenPct: breakeven,
      canLower: false, // 入札の案を出したあとで決める（下）
    });
    if (b)
      cands.push({ kind: "budget", adProduct: c.ad_product, campaignId: c.campaign_id, currentValue: c.daily_budget, proposedValue: b.proposed, reason: b.reason, basis: { ...b.basis, ratioPct: ratio } });
  }

  // 自社商品への広告は、広告がなくても買った人の分まで成果に見えやすいので、上げる案（入札・予算）を出さない
  const purposes = await campaignPurposes();
  const raisesOwn = (x: Candidate) => purposes.get(x.campaignId) === "own" && (x.kind === "bid" || x.kind === "budget") && (x.proposedValue ?? 0) > (x.currentValue ?? 0);
  const bids = (await bidCandidates(camp, today, saleDays)).filter((b) => !raisesOwn(b));
  cands.splice(0, cands.length, ...cands.filter((x) => !raisesOwn(x)));
  const noManual = new Map<string, ManualNeeded>();
  cands.push(...bids, ...(await keywordCandidates(camp, today, saleDays, noManual)));
  for (const x of await focusCandidates((id) => camp.get(id)?.active ?? false))
    if (!cands.some((y) => y.kind === x.kind && y.adGroupId === x.adGroupId && normKeyword(y.keyword ?? "") === normKeyword(x.keyword))) cands.push(x);
  // 予算を下げる案：キャンペーンの実績が N に届き、同じキャンペーンに入札を下げる案がないときだけ（先に入札、予算は最後）
  const lowering = new Set(bids.filter((b) => (b.proposedValue ?? 0) < (b.currentValue ?? 0)).map((b) => b.campaignId));
  for (const c of campaigns) {
    const info = camp.get(c.campaign_id);
    if (!info?.active || !info.reached || lowering.has(c.campaign_id) || cands.some((x) => x.kind === "budget" && x.campaignId === c.campaign_id)) continue;
    const byDay = new Map((c.last7 ?? []).map((x) => [String(x.d).slice(0, 10), Number(x.cost)]));
    const last7Costs = Array.from({ length: 7 }, (_, i) => byDay.get(addDays(from7, i)) ?? 0);
    const skus = c.skus ?? [];
    const known = skus.map((s) => be.bySku.get(s.id)).filter((x): x is number => typeof x === "number");
    const breakeven = known.length > 0 ? Math.min(...known) : be.overall;
    const b = budgetProposal({ dailyBudget: c.daily_budget, last7Costs, cost14: c.cost14, sales14: c.sales14, orders14: c.orders14, targetPct: info.target, breakevenPct: breakeven, canLower: true });
    if (b && b.proposed < (c.daily_budget ?? 0))
      cands.push({ kind: "budget", adProduct: c.ad_product, campaignId: c.campaign_id, currentValue: c.daily_budget, proposedValue: b.proposed, reason: b.reason, basis: { ...b.basis, ratioPct: ratio, needClicks: info.need } });
  }

  // 広告の1日の上限（ルール4）：予算を上げる案は、残りの範囲までにする（100円単位。残りがなければ出さない）
  const cs = await budgetCapStatus();
  if (cs.cap !== null && cs.room !== null) cands.splice(0, cands.length, ...clipBudgetIncreases(cands, cs.cap, cs.room));

  return withActor(actor, async (c) => {
    const open = (
      await c.query<{
        id: number;
        kind: ProposalKind;
        campaign_id: string;
        ad_group_id: string | null;
        target_id: string | null;
        keyword: string | null;
        match_type: string | null;
        proposed_value: number | null;
      }>(`SELECT id, kind, campaign_id, ad_group_id, target_id, keyword, match_type, proposed_value FROM core.ad_change_proposals
           WHERE status = 'proposed' AND NOT (basis ? 'saleId') FOR UPDATE`) // セールの予算の案は作り直さない（sale.ts）
    ).rows;
    const key = (k: string, campaignId: string, adGroupId?: string | null, targetId?: string | null, keyword?: string | null, matchType?: string | null) =>
      [k, campaignId, adGroupId ?? "", targetId ?? "", keyword ?? "", matchType ?? ""].join("\u0000");
    const keyOf = (w: Candidate) => key(w.kind, w.campaignId, w.adGroupId, w.targetId, w.keyword, w.matchType);
    const want = new Map(cands.map((x) => [keyOf(x), x]));
    const out: GenerateSummary = { created: 0, kept: 0, expired: 0 };
    const keep = new Set<string>();
    for (const o of open) {
      const k = key(o.kind, o.campaign_id, o.ad_group_id, o.target_id, o.keyword, o.match_type);
      const w = want.get(k);
      if (w && w.proposedValue === o.proposed_value) {
        keep.add(k);
        out.kept += 1;
      } else {
        await c.query(`UPDATE core.ad_change_proposals SET status = 'expired', error = '作り直したときに当てはまらなくなった' WHERE id = $1`, [o.id]);
        out.expired += 1;
      }
    }
    for (const w of cands) {
      if (keep.has(keyOf(w))) continue;
      keep.add(keyOf(w));
      await c.query(
        `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, target_id, keyword, match_type, current_value, proposed_value, reason, basis)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [w.kind, w.adProduct, w.campaignId, w.adGroupId ?? null, w.targetId ?? null, w.keyword ?? null, w.matchType ?? null, w.currentValue, w.proposedValue, w.reason, JSON.stringify(w.basis)],
      );
      out.created += 1;
    }
    await c.query(
      `INSERT INTO core.settings (key, value, description) VALUES ('ads_manual_needed', $1::jsonb, '「マニュアルを作る」案（マニュアルがないシリーズと昇格させたい語句）')
       ON CONFLICT (key) DO UPDATE SET value = $1::jsonb`,
      [JSON.stringify([...noManual.values()])],
    );
    await c.query(
      `INSERT INTO core.settings (key, value, description) VALUES ('ads_proposals_generated_on', to_jsonb($1::text), '広告の変更案を最後に作った日')
       ON CONFLICT (key) DO UPDATE SET value = to_jsonb($1::text)`,
      [today],
    );
    return out;
  });
}

type CampInfo = Map<
  string,
  { target: number | null; active: boolean; skuIds: number[]; group: string; need: number; cap: number | null; reached: boolean; seriesKey: string | null }
>;

/**
 * 日ごとの実績（直近90日）を、キーごとにまとめる。日ごとの表にその種類の行がまだなければ、14日まとめの表を1日ぶんとして使う
 * （日ごとに残し始めたばかりのとき。追加設計書 10章）
 */
async function judgedRows<K extends string>(dailySql: string, summarySql: string, today: string, keyOf: (r: Record<string, unknown>) => K): Promise<Map<K, { rows: DayRow[]; meta: Record<string, unknown> }>> {
  let rows = await query<Record<string, unknown>>(dailySql, [today]);
  if (rows.length === 0) rows = await query<Record<string, unknown>>(summarySql, [today]);
  const out = new Map<K, { rows: DayRow[]; meta: Record<string, unknown> }>();
  for (const r of rows) {
    const k = keyOf(r);
    const e = out.get(k) ?? { rows: [], meta: r };
    e.rows.push({ date: String(r.d), clicks: Number(r.clicks), orders: Number(r.orders), cost: Number(r.cost), sales: Number(r.sales) });
    out.set(k, e);
  }
  return out;
}

/**
 * 入札の案：自分の入札額を持つ、配信中のターゲットの実績（直近14日。要るクリック数に届かなければ最長90日）から。
 * 時間帯の自動運用をしているキャンペーンでは、自動運用の「基本の入札」を案の元にし、承認したら基本の入札を書き換える（追加設計書 7章：入札を書くのは1か所）
 */
async function bidCandidates(camp: CampInfo, today: string, saleDays: Set<string> = new Set()): Promise<Candidate[]> {
  const targets = await query<{ ad_product: AdProduct; campaign_id: string; ad_group_id: string | null; target_id: string; expression: string; match_type: string | null; target_type: string; bid: number }>(
    `SELECT t.ad_product, t.campaign_id, t.ad_group_id, t.target_id, t.expression, t.match_type, t.target_type, t.bid
       FROM core.ad_targets t WHERE t.state = 'ENABLED' AND NOT t.negative AND t.bid IS NOT NULL ORDER BY t.target_id`,
  );
  const stats = await judgedRows(
    `SELECT target_id, metric_date::text AS d, sum(clicks)::int AS clicks, sum(orders)::int AS orders, sum(cost)::int AS cost, sum(sales)::int AS sales
       FROM core.ad_target_daily WHERE target_id IS NOT NULL AND metric_date >= $1::date - 90 AND metric_date < $1::date GROUP BY target_id, metric_date`,
    `SELECT target_id, ($1::date - 1)::text AS d, sum(clicks)::int AS clicks, sum(orders)::int AS orders, sum(cost)::int AS cost, sum(sales)::int AS sales
       FROM core.ad_target_stats WHERE target_id IS NOT NULL GROUP BY target_id`,
    today,
    (r) => String(r.target_id),
  );
  const bases = new Map(
    (
      await query<{ target_id: string; base_bid: number }>(
        `SELECT b.target_id, b.base_bid FROM core.ad_pacing_bases b JOIN core.ad_pacing_rules r ON r.id = b.rule_id WHERE r.status = 'active'`,
      )
    ).map((b) => [b.target_id, b.base_bid]),
  );
  const out: Candidate[] = [];
  for (const t of targets) {
    const c = camp.get(t.campaign_id);
    const st = stats.get(t.target_id);
    if (!c?.active || !st) continue;
    const w = windowByClicks(st.rows.filter((r) => !saleDays.has(`${t.campaign_id}\u0000${r.date}`)), c.need, today);
    if (w.days === 0) continue;
    const base = bases.get(t.target_id) ?? null;
    const current = base ?? t.bid;
    const what = t.target_type === "keyword" ? `キーワード「${t.expression}」${t.match_type ? `（${t.match_type}）` : ""}` : `ターゲット「${t.expression.slice(0, 60)}」`;
    const p = bidProposal({ bid: current, ...w, need: c.need, targetPct: c.target, label: base !== null ? `${what}（時間帯の自動運用の基本の入札）` : what, cap: c.cap });
    if (p)
      out.push({
        kind: "bid", adProduct: t.ad_product, campaignId: t.campaign_id, adGroupId: t.ad_group_id, targetId: t.target_id,
        currentValue: current, proposedValue: p.proposed, reason: p.reason, basis: { ...p.basis, paced: base !== null ? "yes" : "no" },
      });
  }
  return out;
}

/**
 * キーワードの追加・除外の案：検索語句の実績（直近14日。要るクリック数に届かなければ最長90日）から（SP・SB）。
 * 部品の名前だけの語句は、PC の広告から実績を待たずに除外の案にする（追加設計書 4章）
 */
/** マニュアルがないシリーズ（オートで昇格させたい語句があるのに、足す先がない）。「マニュアルを作る」案（追加設計書 8章） */
export type ManualNeeded = { seriesKey: string; autoCampaignId: string; skuIds: number[]; terms: { term: string; bid: number | null }[] };

async function keywordCandidates(camp: CampInfo, today: string, saleDays: Set<string> = new Set(), noManual?: Map<string, ManualNeeded>): Promise<Candidate[]> {
  const grouped = await judgedRows(
    `SELECT s.ad_product, s.campaign_id, s.ad_group_id, c.targeting, s.search_term, s.metric_date::text AS d,
            sum(s.clicks)::int AS clicks, sum(s.orders)::int AS orders, sum(s.cost)::int AS cost, sum(s.sales)::int AS sales
       FROM core.ad_search_term_daily s JOIN core.ad_campaigns c ON c.campaign_id = s.campaign_id
      WHERE s.metric_date >= $1::date - 90 AND s.metric_date < $1::date
      GROUP BY s.ad_product, s.campaign_id, s.ad_group_id, c.targeting, s.search_term, s.metric_date`,
    `SELECT s.ad_product, s.campaign_id, s.ad_group_id, c.targeting, s.search_term, ($1::date - 1)::text AS d,
            sum(s.clicks)::int AS clicks, sum(s.orders)::int AS orders, sum(s.cost)::int AS cost, sum(s.sales)::int AS sales
       FROM core.ad_search_term_stats s JOIN core.ad_campaigns c ON c.campaign_id = s.campaign_id
      GROUP BY s.ad_product, s.campaign_id, s.ad_group_id, c.targeting, s.search_term`,
    today,
    (r) => [r.ad_product, r.campaign_id, r.ad_group_id ?? "", r.search_term].join("\u0000"),
  );
  const terms = [...grouped.values()]
    .map((g) => ({
      ad_product: g.meta.ad_product as "sp" | "sb",
      campaign_id: String(g.meta.campaign_id),
      ad_group_id: (g.meta.ad_group_id as string | null) ?? null,
      targeting: (g.meta.targeting as string | null) ?? null,
      search_term: String(g.meta.search_term),
      rows: g.rows,
    }))
    .sort((a, b) => (a.campaign_id + a.search_term < b.campaign_id + b.search_term ? -1 : 1));
  // 部品の名前（CPU・GPU）から型番らしい言葉。自社のブランド名は守る
  const modelTokens = partModelTokens(
    (await query<{ name: string; model_no: string }>(`SELECT name, model_no FROM core.part_models WHERE active AND category IN ('cpu', 'gpu')`)).flatMap((m) => [m.name, m.model_no]),
  );
  const protect = [brandName()];
  const [unrelated, rivalWords, purposes] = await Promise.all([unrelatedTerms(), rivalBrandWords(), campaignPurposes()]);
  if (terms.length === 0) return [];
  // 今あるキーワード（完全一致の追加先・除外）と、マニュアルの SP の広告グループ（オートから足す先）
  const existing = await query<{ campaign_id: string; ad_group_id: string | null; expression: string; negative: boolean; match_type: string | null }>(
    `SELECT campaign_id, ad_group_id, expression, negative, match_type FROM core.ad_targets WHERE target_type = 'keyword' AND state <> 'ARCHIVED'`,
  );
  const has = new Set(existing.map((e) => `${e.negative ? "neg" : "pos"}:${e.ad_group_id ?? e.campaign_id}:${normKeyword(e.expression)}:${e.negative ? "" : (e.match_type ?? "")}`));
  const hasCampNeg = new Set(existing.filter((e) => e.negative).map((e) => `${e.campaign_id}:${normKeyword(e.expression)}`));
  const manualGroups = await query<{ campaign_id: string; ad_group_id: string; sku_ids: number[] }>(
    `SELECT g.campaign_id, g.ad_group_id,
            coalesce((SELECT array_agg(DISTINCT l.sku_id) FROM core.ad_ads a JOIN core.amazon_listings l ON l.asin = ANY(a.asins)
                       WHERE a.ad_group_id = g.ad_group_id AND a.state <> 'ARCHIVED'), '{}') AS sku_ids
       FROM core.ad_groups g JOIN core.ad_campaigns c ON c.campaign_id = g.campaign_id
      WHERE g.ad_product = 'sp' AND g.state = 'ENABLED' AND upper(c.state) = 'ENABLED' AND c.targeting = 'manual'
      ORDER BY g.ad_group_id`,
  );
  // 商品・カテゴリを狙う広告グループ（商品ターゲティング）には、キーワードを足せない。
  // 自社商品・想定敵の広告は狙う検索を決めてあるので、ほかの広告で売れた語句を足す先にしない
  const productGroups = new Set(
    (await query<{ id: string }>(`SELECT DISTINCT ad_group_id AS id FROM core.ad_targets WHERE ad_product = 'sp' AND ad_group_id IS NOT NULL AND NOT negative AND target_type IN ('product', 'category') AND state <> 'ARCHIVED'
       AND ad_group_id NOT IN (SELECT ad_group_id FROM core.ad_targets WHERE ad_group_id IS NOT NULL AND NOT negative AND target_type = 'keyword' AND state <> 'ARCHIVED')`)).map((r) => r.id),
  );
  const keywordGroups = manualGroups.filter((m) => !productGroups.has(m.ad_group_id) && !purposes.has(m.campaign_id));
  const out: Candidate[] = [];
  for (const t of terms) {
    const c = camp.get(t.campaign_id);
    if (!c?.active) continue;
    const w = windowByClicks(t.rows.filter((r) => !saleDays.has(`${t.campaign_id}\u0000${r.date}`)), c.need, today);
    if (w.days === 0) continue;
    const input = { term: t.search_term, ...w, need: c.need, targetPct: c.target, cap: c.cap };
    const negated = has.has(`neg:${t.ad_group_id}:${normKeyword(t.search_term)}:`) || hasCampNeg.has(`${t.campaign_id}:${normKeyword(t.search_term)}`);
    const component = c.group === "pc" && w.orders === 0 && isComponentOnlyTerm(t.search_term, modelTokens, protect);
    const why = c.group === "pc" && w.orders === 0 && c.seriesKey && !isProtectedTerm(t.search_term, rivalWords) ? unrelated.get(`${c.seriesKey}\u0000${termNorm(t.search_term)}`) : undefined;
    const neg = component ? componentNegativeProposal(t.search_term, w.clicks) : why !== undefined ? relevanceNegativeProposal(t.search_term, w.clicks, why) : negativeProposal(input);
    if (neg && t.ad_group_id && !negated) {
      out.push({ kind: "keyword_negative", adProduct: t.ad_product, campaignId: t.campaign_id, adGroupId: t.ad_group_id, keyword: t.search_term.slice(0, 200), matchType: "EXACT", currentValue: null, proposedValue: null, reason: neg.reason, basis: neg.basis });
      continue;
    }
    const add = harvestProposal(input);
    if (!add) continue;
    // 足す先：マニュアル（または SB）ならその広告グループ、オートなら同じ機種を広告しているマニュアルの SP の広告グループ
    let dest: { campaignId: string; adGroupId: string } | null = null;
    if (t.ad_group_id && !productGroups.has(t.ad_group_id) && (t.ad_product === "sb" || t.targeting === "manual")) dest = { campaignId: t.campaign_id, adGroupId: t.ad_group_id };
    else if (t.ad_product === "sp") {
      // 同じシリーズのマニュアルの広告グループ（追加設計書 8章）。なければ同じ機種を広告しているもの
      const g =
        (c.seriesKey ? keywordGroups.find((m) => camp.get(m.campaign_id)?.seriesKey === c.seriesKey) : undefined) ??
        keywordGroups.find((m) => m.sku_ids.some((id) => c.skuIds.includes(Number(id))));
      if (g) dest = { campaignId: g.campaign_id, adGroupId: g.ad_group_id };
    }
    if (!dest && noManual && t.ad_product === "sp" && t.targeting === "auto" && c.seriesKey) {
      const m = noManual.get(c.seriesKey) ?? { seriesKey: c.seriesKey, autoCampaignId: t.campaign_id, skuIds: c.skuIds, terms: [] };
      if (m.terms.length < 50 && !m.terms.some((x) => normKeyword(x.term) === normKeyword(t.search_term))) m.terms.push({ term: t.search_term.slice(0, 200), bid: add.bid ?? null });
      noManual.set(c.seriesKey, m);
    }
    if (!dest || has.has(`pos:${dest.adGroupId}:${normKeyword(t.search_term)}:EXACT`)) continue;
    if (out.some((o) => o.kind === "keyword_add" && o.adGroupId === dest.adGroupId && normKeyword(o.keyword ?? "") === normKeyword(t.search_term))) continue;
    out.push({
      kind: "keyword_add",
      adProduct: dest.campaignId === t.campaign_id ? t.ad_product : "sp",
      campaignId: dest.campaignId,
      adGroupId: dest.adGroupId,
      keyword: t.search_term.slice(0, 200),
      matchType: "EXACT",
      currentValue: null,
      proposedValue: add.bid,
      reason: add.reason,
      // オートから昇格するときは、同じ語句をオートの広告グループで完全一致の除外にする（実績が割れないように。追加が成功してから）
      basis: { ...add.basis, fromCampaign: t.campaign_id, ...(t.targeting === "auto" && t.ad_group_id && dest.campaignId !== t.campaign_id ? { pairAdGroupId: t.ad_group_id, pairCampaignId: t.campaign_id } : {}) },
    });
  }
  return out;
}

/** 1日1回（実績の読み込みのあと）。今日まだ作っていなければ作る */
export async function generateProposalsIfDue(now: Date = new Date()): Promise<GenerateSummary | null> {
  const [r] = await query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'ads_proposals_generated_on'`);
  if (r?.v === todayJst(now)) return null;
  return generateProposals(SYSTEM, now);
}

export type ProposalRow = {
  id: number;
  kind: ProposalKind;
  adProduct: AdProduct;
  campaignId: string;
  campaignName: string;
  currentValue: number | null;
  proposedValue: number | null;
  reason: string;
  status: "proposed" | "applied" | "failed" | "rejected" | "expired";
  keyword: string | null;
  matchType: string | null;
  aiNote: string | null;
  targetId: string | null;
  targetText: string | null;
  targetMatch: string | null;
  adGroupName: string | null;
  createdAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  error: string | null;
  /** rule＝プログラムの案、manual＝代表が画面で変えた */
  origin: "rule" | "manual";
  newName: string | null;
};

const SELECT_ROWS = `SELECT p.id, p.kind, p.ad_product AS "adProduct", p.campaign_id AS "campaignId", c.name AS "campaignName",
        p.current_value AS "currentValue", p.proposed_value AS "proposedValue", p.reason, p.status, p.created_at AS "createdAt",
        p.keyword, p.match_type AS "matchType", p.ai_note AS "aiNote", p.target_id AS "targetId", t.expression AS "targetText", t.match_type AS "targetMatch", g.name AS "adGroupName",
        p.decided_at AS "decidedAt", u.display_name AS "decidedBy", p.error, p.origin, p.new_name AS "newName"
   FROM core.ad_change_proposals p JOIN core.ad_campaigns c ON c.campaign_id = p.campaign_id
   LEFT JOIN core.ad_targets t ON t.target_id = p.target_id
   LEFT JOIN core.ad_groups g ON g.ad_group_id = p.ad_group_id
   LEFT JOIN core.users u ON u.id = p.decided_by`;

export async function listOpenProposals(): Promise<ProposalRow[]> {
  return query<ProposalRow>(`${SELECT_ROWS} WHERE p.status IN ('proposed', 'failed') AND p.origin = 'rule' ORDER BY p.status = 'failed' DESC, p.kind, p.id`);
}

export async function listRecentDecisions(limit = 30): Promise<ProposalRow[]> {
  return query<ProposalRow>(`${SELECT_ROWS} WHERE (p.status IN ('applied', 'rejected', 'expired') OR p.origin = 'manual') ORDER BY coalesce(p.decided_at, p.created_at) DESC LIMIT $1`, [limit]);
}

export async function countOpenProposals(): Promise<number> {
  const [r] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.ad_change_proposals WHERE status IN ('proposed', 'failed') AND origin = 'rule'`);
  return r?.n ?? 0;
}

/** 見送る（反映しない） */
export async function rejectProposal(userId: number, id: number): Promise<{ ok: boolean; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    const r = await c.query(
      `UPDATE core.ad_change_proposals SET status = 'rejected', decided_by = $2, decided_at = now() WHERE id = $1 AND status = 'proposed'`,
      [id, userId],
    );
    return r.rowCount ? { ok: true, message: "見送りました。" } : { ok: false, message: "この案はもう決まっています。画面を読み直してください。" };
  });
}

/**
 * 承認して反映する。代表が押したときだけ呼ぶ（ルール4）。
 * 写してある今の設定が案と合っているか確かめてから、広告 API で変える。結果（反映・失敗）を残す
 */
export async function approveProposal(
  userId: number,
  id: number,
  config: AdsConfig | null = adsConfigFromEnv(),
  f: Fetch = fetch,
): Promise<{ ok: boolean; message: string }> {
  const actor: Actor = { kind: "user", userId };
  const [p] = await query<{
    kind: ProposalKind;
    ad_product: AdProduct;
    campaign_id: string;
    ad_group_id: string | null;
    target_id: string | null;
    keyword: string | null;
    current_value: number | null;
    proposed_value: number | null;
    status: string;
    state: string | null;
    daily_budget: number | null;
    target_state: string | null;
    target_bid: number | null;
    has_product: boolean;
    group_keywords: { e: string; neg: boolean; m: string | null }[] | null;
    origin: string;
    pacing_base: number | null;
    basis: Record<string, unknown> | null;
  }>(
    `SELECT p.origin, p.kind, p.ad_product, p.campaign_id, p.ad_group_id, p.target_id, p.keyword, p.current_value, p.proposed_value, p.status, p.basis,
            upper(c.state) AS state, c.daily_budget::int AS daily_budget, t.state AS target_state, t.bid AS target_bid,
            EXISTS (SELECT 1 FROM core.ad_targets k WHERE k.target_type = 'product' AND k.state <> 'ARCHIVED' AND k.ad_group_id = p.ad_group_id
                      AND k.negative = (p.kind = 'product_negative') AND upper(k.expression) = p.keyword) AS has_product,
            (SELECT json_agg(json_build_object('e', k.expression, 'neg', k.negative, 'm', k.match_type)) FROM core.ad_targets k
              WHERE k.target_type = 'keyword' AND k.state <> 'ARCHIVED' AND (k.ad_group_id = p.ad_group_id OR (k.negative AND k.campaign_id = p.campaign_id AND k.level = 'campaign'))) AS group_keywords,
            (SELECT b.base_bid FROM core.ad_pacing_bases b JOIN core.ad_pacing_rules r ON r.id = b.rule_id
              WHERE r.status = 'active' AND b.target_id = p.target_id LIMIT 1) AS pacing_base
       FROM core.ad_change_proposals p JOIN core.ad_campaigns c ON c.campaign_id = p.campaign_id
       LEFT JOIN core.ad_targets t ON t.target_id = p.target_id
      WHERE p.id = $1`,
    [id],
  );
  if (!p || !["proposed", "failed"].includes(p.status) || p.origin !== "rule") return { ok: false, message: "この案はもう決まっています。画面を読み直してください。" };
  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };

  const kw = p.keyword ? normKeyword(p.keyword) : "";
  const groupKw = p.group_keywords ?? [];
  const stale =
    (p.kind === "budget" && p.daily_budget !== p.current_value) ||
    (p.kind === "pause" && p.state !== "ENABLED") ||
    (p.kind === "resume" && p.state !== "PAUSED") ||
    // 時間帯の自動運用中のターゲットは、自動運用の基本の入札と比べる（入札そのものは毎時変わるため）
    (p.kind === "bid" && (p.target_state !== "ENABLED" || (p.pacing_base ?? p.target_bid) !== p.current_value)) ||
    (p.kind === "keyword_add" && (p.state !== "ENABLED" || groupKw.some((k) => !k.neg && k.m === "EXACT" && normKeyword(k.e) === kw))) ||
    (p.kind === "keyword_negative" && groupKw.some((k) => k.neg && normKeyword(k.e) === kw)) ||
    (p.kind === "product_add" && (p.state !== "ENABLED" || p.has_product)) ||
    (p.kind === "product_negative" && p.has_product);
  if (stale) {
    await withActor(actor, (c) =>
      c.query(`UPDATE core.ad_change_proposals SET status = 'expired', error = '広告の設定が案を作ったときから変わっていた' WHERE id = $1 AND status = 'proposed'`, [id]),
    );
    return { ok: false, message: "広告の設定が案を作ったときから変わっていたので、反映しませんでした（案は古くなったにしました）。" };
  }
  // 広告の1日の上限を超える予算の引き上げ・再開はしない（ルール4）
  if (p.kind === "budget" || p.kind === "resume") {
    const cs = await budgetCapStatus();
    const delta = p.kind === "budget" ? (p.proposed_value ?? 0) - (p.current_value ?? 0) : (p.daily_budget ?? 0);
    const ok = capCheck(cs.cap, cs.used, delta);
    if (!ok.ok) return ok;
    // 内訳（PC／小物）の上限も超えない（追加設計書 14章）
    const grp = (await campaignGroups()).get(p.campaign_id) ?? "pc";
    const sub = subcapCheck(await subcapStatus(), grp, delta);
    if (!sub.ok) return sub;
  }
  const isProduct = p.kind === "product_add" || p.kind === "product_negative";
  if (isProduct && (p.ad_product !== "sp" || !p.ad_group_id || !p.keyword)) return { ok: false, message: "この案は反映できません（広告グループか商品がありません）。" };
  if ((p.kind === "keyword_add" || p.kind === "keyword_negative") && (p.ad_product === "sd" || !p.ad_group_id || !p.keyword))
    return { ok: false, message: "この案は反映できません（広告グループかキーワードがありません）。" };

  const access = await getAdsAccess(config, actor, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。設定 → Amazon 広告で選んでください。" };
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };
  const campaignChange = p.kind === "budget" ? { dailyBudget: p.proposed_value! } : { state: p.kind === "pause" ? ("PAUSED" as const) : ("ENABLED" as const) };
  let result: { ok: true } | { ok: false; error: string };
  let newTargetId: string | null = null;
  let pair: { ok: true; targetId: string | null; adGroupId: string; campaignId: string } | { ok: false; error: string } | null = null;
  try {
    let body: unknown;
    if (p.kind === "bid") body = await updateTargets(call, p.ad_product, targetBidBody(p.ad_product, p.target_id!, p.proposed_value!), f);
    else if (p.kind === "keyword_add" || p.kind === "keyword_negative")
      body = await createTargets(call, createKeywordBody(p.ad_product as "sp" | "sb", p.ad_group_id!, p.keyword!, p.kind === "keyword_negative", p.proposed_value), f);
    else if (isProduct) body = await createTargets(call, createProductBody(p.ad_group_id!, p.keyword!, p.kind === "product_negative", p.proposed_value), f);
    else body = await updateCampaign(call, p.ad_product, campaignUpdateBody(p.ad_product, p.campaign_id, campaignChange), f);
    result = updateResult(p.ad_product, body);
    if (result.ok && (isProduct || p.kind === "keyword_add" || p.kind === "keyword_negative")) newTargetId = createdTargetId(body);
    // 昇格の対：追加が成功したら、オートの広告グループで同じ語句を完全一致の除外にする（失敗しても追加はそのまま。結果を伝える）
    const pairGroup = typeof p.basis?.pairAdGroupId === "string" ? p.basis.pairAdGroupId : null;
    const pairCampaign = typeof p.basis?.pairCampaignId === "string" ? p.basis.pairCampaignId : null;
    if (result.ok && p.kind === "keyword_add" && pairGroup && pairCampaign) {
      try {
        const nb = await createTargets(call, createKeywordBody("sp", pairGroup, p.keyword!, true, null), f);
        const nr = updateResult("sp", nb);
        pair = nr.ok ? { ok: true, targetId: createdTargetId(nb), adGroupId: pairGroup, campaignId: pairCampaign } : { ok: false, error: nr.error };
      } catch (e) {
        pair = { ok: false, error: e instanceof AdsError ? e.message : "広告 API につながりませんでした。" };
      }
    }
  } catch (e) {
    result = { ok: false, error: e instanceof AdsError ? e.message : "広告 API につながりませんでした。" };
  }

  return withActor(actor, async (c) => {
    if (!result.ok) {
      await c.query(`UPDATE core.ad_change_proposals SET status = 'failed', decided_by = $2, decided_at = now(), error = $3 WHERE id = $1`, [id, userId, result.error]);
      return { ok: false, message: `反映できませんでした：${result.error}` };
    }
    await c.query(`UPDATE core.ad_change_proposals SET status = 'applied', decided_by = $2, decided_at = now(), applied_at = now(), error = NULL WHERE id = $1`, [
      id,
      userId,
    ]);
    // 写しも合わせる（次に中身を読むときにも Amazon から読み直す）
    if (p.kind === "budget") await c.query(`UPDATE core.ad_campaigns SET daily_budget = $2, updated_at = now() WHERE campaign_id = $1`, [p.campaign_id, p.proposed_value]);
    else if (p.kind === "pause" || p.kind === "resume")
      await c.query(`UPDATE core.ad_campaigns SET state = $2, updated_at = now() WHERE campaign_id = $1`, [p.campaign_id, campaignChange.state]);
    else if (p.kind === "bid") {
      await c.query(`UPDATE core.ad_targets SET bid = $2 WHERE target_id = $1`, [p.target_id, p.proposed_value]);
      // 時間帯の自動運用中なら、基本の入札も書き換える（次の毎時の処理から、新しい基本 × 時間帯の割合になる。入札を書くのは1か所）
      if (p.pacing_base !== null)
        await c.query(
          `UPDATE core.ad_pacing_bases SET base_bid = $2, set_at = now() WHERE target_id = $1 AND rule_id IN (SELECT id FROM core.ad_pacing_rules WHERE status = 'active')`,
          [p.target_id, p.proposed_value],
        );
    }
    else if (newTargetId)
      await c.query(
        `INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, negative, match_type, expression, state, bid)
         VALUES ($1, $2, $3, $4, 'ad_group', $8, $5, $9, $6, 'ENABLED', $7) ON CONFLICT (target_id) DO NOTHING`,
        [newTargetId, p.campaign_id, p.ad_group_id, p.ad_product, p.kind === "keyword_negative" || p.kind === "product_negative", p.keyword, p.kind === "keyword_add" || p.kind === "product_add" ? p.proposed_value : null,
         isProduct ? "product" : "keyword", isProduct ? "PRODUCT_EXACT" : "EXACT"],
      );
    if (pair?.ok) {
      await c.query(
        `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, keyword, match_type, reason, basis, status, decided_by, decided_at, applied_at)
         VALUES ('keyword_negative', 'sp', $1, $2, $3, 'EXACT', $4, $5, 'applied', $6, now(), now())`,
        [pair.campaignId, pair.adGroupId, p.keyword, `昇格の対：マニュアルに完全一致で足したので、オートでは「${p.keyword}」を完全一致の除外にしました。`, JSON.stringify({ pairOf: id }), userId],
      );
      if (pair.targetId)
        await c.query(
          `INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, negative, match_type, expression, state, bid)
           VALUES ($1, $2, $3, 'sp', 'ad_group', 'keyword', true, 'EXACT', $4, 'ENABLED', NULL) ON CONFLICT (target_id) DO NOTHING`,
          [pair.targetId, pair.campaignId, pair.adGroupId, p.keyword],
        );
      return { ok: true, message: "広告に反映しました（オートの広告グループでは同じ語句を除外にしました）。" };
    }
    if (pair && !pair.ok) return { ok: true, message: `マニュアルに足しました。オートでの除外はできませんでした：${pair.error}（あとで手で除外してください）` };
    return { ok: true, message: "広告に反映しました。" };
  });
}

/** 「マニュアルを作る」案（最後に変更案を作ったときのもの）。シリーズ名と、広告できる出品をつけて返す。読むだけ */
export async function listManualNeeded(): Promise<{ seriesKey: string; name: string; listingIds: number[]; terms: { term: string; bid: number | null }[] }[]> {
  const [row] = await query<{ v: ManualNeeded[] | null }>(`SELECT value AS v FROM core.settings WHERE key = 'ads_manual_needed'`);
  const list = Array.isArray(row?.v) ? row.v : [];
  if (list.length === 0) return [];
  const [names, listings] = await Promise.all([
    query<{ key: string; name: string }>(
      `SELECT 'series:' || id AS key, name FROM core.listing_series UNION ALL SELECT 'sku:' || id, code || ' ' || name FROM core.skus`,
    ),
    query<{ id: number; sku_id: number }>(`SELECT id::int AS id, sku_id::int AS sku_id FROM core.amazon_listings WHERE active ORDER BY id`),
  ]);
  const nameOf = new Map(names.map((n) => [n.key, n.name]));
  return list.map((m) => ({
    seriesKey: m.seriesKey,
    name: nameOf.get(m.seriesKey) ?? m.seriesKey,
    listingIds: listings.filter((l) => m.skuIds.map(Number).includes(l.sku_id)).map((l) => l.id),
    terms: m.terms,
  }));
}
