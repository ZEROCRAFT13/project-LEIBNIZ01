import "server-only";
import { conversionRate, cpcCap } from "@/lib/amazon-ads/judge-calc";
import { activeSalePcts, stepSales } from "@/lib/amazon-ads/sale";
import { withSalePct } from "@/lib/amazon-ads/sale-calc";
import { adsConfigFromEnv, type AdsConfig } from "@/lib/amazon-ads/calc";
import { budgetCapStatus } from "@/lib/amazon-ads/cap";
import { AdsError, budgetUsage, updateTargets, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess } from "@/lib/amazon-ads/connection";
import { jstHourMinute, pacedBid, pacingDecision, parseBudgetUsage, type PacingRule } from "@/lib/amazon-ads/pacing-calc";
import { maxCpc } from "@/lib/amazon-ads/plan-calc";
import { updateResult } from "@/lib/amazon-ads/proposal-calc";
import { targetAcosForSkus } from "@/lib/amazon-ads/proposals";
import { query, withActor, type Actor } from "@/lib/db";
import { todayJst } from "@/lib/format";

// 広告の自動運用（仕様書 F14、CLAUDE.md ルール4の例外）。毎時（Cloud Scheduler）動く：
//   1. 配信中のキャンペーン（SP・SB・SD）の、今日の予算の使い具合を読んで残す（読むだけ。時間ごとの広告費の使われ方・今日の使った額の目安）
//   2. 代表が承認した運用ルールがあれば、対象のキャンペーンの入札を、時間帯と使い具合から決めた割合に変える
//      ・入札は基本の入札（ルールを始めたときの入札）の min_pct〜max_pct。1クリックの上限も超えない。止めない
//      ・予算の額は変えない（1日の上限は超えない）。1日の上限が決まっていなければ動かさない
//      ・変えたことは、理由・使い具合・割合と一緒に core.ad_auto_changes に残す

const SYSTEM: Actor = { kind: "system" };
const KIND = "amazon_ads_hourly";

type ActiveRule = PacingRule & { id: number; campaignIds: string[] };

type UsageCall = { accessToken: string; clientId: string; profileId: string };

/** 配信中のキャンペーン（SP・SB・SD）の予算の使い具合を読み、残す。読めた件数と、SP の読めた値を返す */
async function captureBudgetUsage(
  call: UsageCall,
  actor: Actor,
  now: Date,
  f: Fetch,
): Promise<{ usage: Map<string, number>; read: number; spErrors: number; otherErrors: string[]; reauth: string | null }> {
  const campaigns = await query<{ campaign_id: string; ad_product: "sp" | "sb" | "sd" }>(
    `SELECT campaign_id, ad_product FROM core.ad_campaigns WHERE upper(state) = 'ENABLED' ORDER BY ad_product, campaign_id`,
  );
  const usage = new Map<string, number>();
  const at = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const out = { usage, read: 0, spErrors: 0, otherErrors: [] as string[], reauth: null as string | null };
  for (const product of ["sp", "sb", "sd"] as const) {
    const list = campaigns.filter((c) => c.ad_product === product);
    for (let i = 0; i < list.length; i += 100) {
      const ids = list.slice(i, i + 100).map((c) => c.campaign_id);
      try {
        const rows = parseBudgetUsage(await budgetUsage(call, product, ids, f)).filter((r) => ids.includes(r.campaignId));
        await withActor(actor, async (c) => {
          for (const r of rows) {
            await c.query(`INSERT INTO core.ad_budget_usage (campaign_id, captured_at, usage_pct, budget) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [
              r.campaignId,
              at,
              r.usagePct,
              r.budget,
            ]);
            if (product === "sp") usage.set(r.campaignId, r.usagePct);
          }
        });
        out.read += rows.length;
      } catch (e) {
        if (e instanceof AdsError && e.needsReauth) return { ...out, reauth: e.message };
        if (product === "sp") out.spErrors += 1;
        else if (!out.otherErrors.includes(product.toUpperCase())) out.otherErrors.push(product.toUpperCase());
      }
    }
  }
  return out;
}

/** 今の予算の使い具合を読む（画面の「今の使い具合を読む」。読むだけで、広告は変えない） */
export async function readBudgetUsageNow(
  userId: number,
  config: AdsConfig | null = adsConfigFromEnv(),
  f: Fetch = fetch,
  now: Date = new Date(),
): Promise<{ ok: boolean; message: string }> {
  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };
  const actor: Actor = { kind: "user", userId };
  const access = await getAdsAccess(config, actor, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。設定 → Amazon 広告で選んでください。" };
  const r = await captureBudgetUsage({ accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId }, actor, now, f);
  if (r.reauth) return { ok: false, message: r.reauth };
  const failed = [...(r.spErrors ? ["SP"] : []), ...r.otherErrors];
  return failed.length
    ? { ok: r.read > 0, message: `${r.read}件を読みました。${failed.join("・")} は読めませんでした（少し待ってからやり直してください）。` }
    : { ok: true, message: `${r.read}件の使い具合を読みました。` };
}

export async function activeRule(): Promise<ActiveRule | null> {
  const [r] = await query<{ id: number; peak_start_hour: number; peak_end_hour: number; min_pct: number; max_pct: number; max_bid: number | null; ids: string[] }>(
    `SELECT r.id::int AS id, r.peak_start_hour, r.peak_end_hour, r.min_pct, r.max_pct, r.max_bid,
            coalesce(array_agg(pc.campaign_id) FILTER (WHERE pc.campaign_id IS NOT NULL), '{}') AS ids
       FROM core.ad_pacing_rules r LEFT JOIN core.ad_pacing_campaigns pc ON pc.rule_id = r.id
      WHERE r.status = 'active' GROUP BY r.id`,
  );
  return r
    ? { id: r.id, peakStart: r.peak_start_hour, peakEnd: r.peak_end_hour, minPct: r.min_pct, maxPct: r.max_pct, maxBid: r.max_bid, campaignIds: r.ids }
    : null;
}

export type HourlySummary = { usageRead: number; campaignsPaced: number; targetsChanged: number; errors: number; note?: string };

/** 毎時の処理（Cloud Scheduler から）。読む・記録する・承認したルールの範囲で入札を変える */
export async function runAdsHourly(config: AdsConfig | null = adsConfigFromEnv(), f: Fetch = fetch, now: Date = new Date()): Promise<{ ok: boolean; summary: HourlySummary }> {
  const summary: HourlySummary = { usageRead: 0, campaignsPaced: 0, targetsChanged: 0, errors: 0 };
  if (!config) return { ok: true, summary: { ...summary, note: "広告 API の鍵がない環境" } };
  const run = await withActor(SYSTEM, (c) => c.query<{ id: number }>(`INSERT INTO core.integration_runs (kind, mode) VALUES ($1, 'scheduled') RETURNING id`, [KIND]));
  const finish = async (ok: boolean, error: string | null) => {
    await withActor(SYSTEM, (c) =>
      c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = $2, error = $3, summary = $4 WHERE id = $1`, [run.rows[0].id, ok, error, JSON.stringify(summary)]),
    );
    return { ok, summary };
  };
  const access = await getAdsAccess(config, SYSTEM, f);
  if (!access.ok) return finish(false, access.error.slice(0, 300));
  if (!access.profileId) return finish(true, null);
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };

  // 1. 予算の使い具合を読んで残す（SP は自動運用に使う。SB・SD は読めなくても毎時の処理は失敗にしない）
  const cap1 = await captureBudgetUsage(call, SYSTEM, now, f);
  if (cap1.reauth) return finish(false, cap1.reauth);
  const usage = cap1.usage;
  summary.usageRead += cap1.read;
  summary.errors += cap1.spErrors;
  if (cap1.otherErrors.length) summary.note = `予算の使い具合を読めなかった：${cap1.otherErrors.join("、")}`;

  // 2. セールの始まり・終わりを記録する（終わったら予算を戻す案。追加設計書 7章）
  try {
    const st = await stepSales(now);
    if (st.started + st.ended + st.blocked > 0) summary.note = `${summary.note ? `${summary.note}／` : ""}セール：始まった ${st.started}・終わった ${st.ended}・始められなかった ${st.blocked}`;
  } catch {
    // 次の回にやり直す
  }
  const sales = await activeSalePcts(now);
  // 3. 承認した運用ルールがあれば、入札を変える（入札 ＝ 基本 × 時間帯の割合 × セールの倍率。1つの処理で書く）
  const rule = await activeRule();
  if (!rule) return finish(summary.errors === 0, null);
  const cap = await budgetCapStatus();
  if (cap.cap === null) {
    summary.note = "広告の1日の上限が決まっていないので、自動運用はしません";
    return finish(true, null);
  }
  const { hour, minute } = jstHourMinute(now);
  for (const campaignId of rule.campaignIds) {
    const [camp] = await query<{ state: string; ad_product: string }>(`SELECT upper(state) AS state, ad_product FROM core.ad_campaigns WHERE campaign_id = $1`, [campaignId]);
    if (!camp || camp.ad_product !== "sp" || camp.state !== "ENABLED") continue;
    const base0 = pacingDecision(hour, minute, usage.get(campaignId) ?? null, rule);
    const sale = sales.get(campaignId) ?? null;
    const decision = sale ? { ...base0, pct: withSalePct(base0.pct, sale.pct), reason: `${base0.reason}（セール「${sale.name}」の倍率 ${sale.pct}% を掛けた）` } : base0;
    // 入札を持つターゲット（キーワード・オートのまとまり・商品）。基本の入札がなければ、今の入札（なければ広告グループの入札）を基本にする
    const targets = await query<{ target_id: string; base_bid: number | null; last_bid: number | null; bid: number | null; group_bid: number | null }>(
      `SELECT t.target_id, b.base_bid, b.last_bid, t.bid, g.default_bid AS group_bid
         FROM core.ad_targets t
         LEFT JOIN core.ad_groups g ON g.ad_group_id = t.ad_group_id
         LEFT JOIN core.ad_pacing_bases b ON b.rule_id = $2 AND b.target_id = t.target_id
        WHERE t.campaign_id = $1 AND t.ad_product = 'sp' AND t.level = 'ad_group' AND NOT t.negative AND t.state = 'ENABLED'
        ORDER BY t.target_id`,
      [campaignId, rule.id],
    );
    const plan: { targetId: string; base: number; bid: number; isNew: boolean }[] = [];
    for (const t of targets) {
      const base = t.base_bid ?? t.bid ?? t.group_bid;
      if (base === null || base < 2) continue;
      const bid = pacedBid(base, decision.pct, rule.maxBid);
      const current = t.last_bid ?? t.bid ?? t.group_bid;
      if (t.base_bid === null || bid !== current) plan.push({ targetId: t.target_id, base, bid, isNew: t.base_bid === null });
    }
    if (plan.length === 0) continue;
    summary.campaignsPaced += 1;
    await withActor(SYSTEM, async (c) => {
      for (const p of plan.filter((x) => x.isNew))
        await c.query(`INSERT INTO core.ad_pacing_bases (rule_id, target_id, campaign_id, base_bid) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [rule.id, p.targetId, campaignId, p.base]);
    });
    const change = plan.filter((p) => {
      const t = targets.find((x) => x.target_id === p.targetId)!;
      return p.bid !== (t.last_bid ?? t.bid ?? t.group_bid);
    });
    if (change.length === 0) continue;
    let ok = true;
    let error: string | null = null;
    for (let i = 0; i < change.length && ok; i += 100) {
      const chunk = change.slice(i, i + 100);
      try {
        const body = await updateTargets(call, "sp", { targets: chunk.map((p) => ({ targetId: p.targetId, bid: { bid: p.bid } })) }, f);
        const r = updateResult("sp", body);
        if (!r.ok) {
          ok = false;
          error = r.error;
        }
        const done = new Set(okTargetIds(body, chunk.map((p) => p.targetId)));
        await withActor(SYSTEM, async (c) => {
          for (const p of chunk.filter((x) => done.has(x.targetId))) {
            await c.query(`UPDATE core.ad_pacing_bases SET last_bid = $3 WHERE rule_id = $1 AND target_id = $2`, [rule.id, p.targetId, p.bid]);
            await c.query(`UPDATE core.ad_targets SET bid = $2 WHERE target_id = $1`, [p.targetId, p.bid]);
          }
        });
        summary.targetsChanged += done.size;
      } catch (e) {
        ok = false;
        error = e instanceof AdsError ? e.message : "広告 API につながりませんでした";
      }
    }
    if (!ok) summary.errors += 1;
    await withActor(SYSTEM, (c) =>
      c.query(
        `INSERT INTO core.ad_auto_changes (rule_id, campaign_id, hour_jst, usage_pct, multiplier_pct, targets_changed, reason, ok, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [rule.id, campaignId, hour, usage.get(campaignId) ?? null, decision.pct, change.length, decision.reason.slice(0, 300), ok, error?.slice(0, 300) ?? null],
      ),
    );
  }
  return finish(summary.errors === 0, null);
}

/** v1 の update の返事から、変えられたターゲットの ID（返事が index だけなら、その順の ID） */
function okTargetIds(body: unknown, ids: string[]): string[] {
  const success = (body as { success?: { index?: number; target?: { targetId?: unknown } }[] } | null)?.success ?? [];
  return success
    .map((s) => (typeof s.target?.targetId === "string" ? s.target.targetId : typeof s.target?.targetId === "number" ? String(s.target.targetId) : typeof s.index === "number" ? ids[s.index] : undefined))
    .filter((x): x is string => typeof x === "string" && ids.includes(x));
}

// ---------- 代表の操作：始める・止める ----------

/**
 * 運用ルールを始める（代表の承認）。1日の上限が決まっていること、対象が SP の配信中のキャンペーンであること。
 * 1クリックの上限は、直近30日の SP の実績と目標の ACOS から計算する（実績が少なければ、定価から仮の上限を付ける）
 */
export async function startPacing(
  userId: number,
  v: { peakStart: number; peakEnd: number; minPct: number; maxPct: number; campaignIds: string[] },
  now: Date = new Date(),
): Promise<{ ok: boolean; message: string }> {
  const cap = await budgetCapStatus();
  if (cap.cap === null) return { ok: false, message: "先に広告の1日の上限を決めてください（自動運用は上限の中でだけ動きます）。" };
  const rows = await query<{ campaign_id: string }>(
    `SELECT campaign_id FROM core.ad_campaigns WHERE campaign_id = ANY($1) AND ad_product = 'sp' AND upper(state) = 'ENABLED'`,
    [v.campaignIds],
  );
  if (rows.length !== v.campaignIds.length) return { ok: false, message: "SP の配信中のキャンペーンだけを選んでください。" };
  const skus = await query<{ sku_id: number }>(
    `SELECT DISTINCT l.sku_id::int AS sku_id FROM core.ad_ads a JOIN core.amazon_listings l ON l.seller_sku = ANY(a.seller_skus) OR l.asin = ANY(a.asins) WHERE a.campaign_id = ANY($1)`,
    [v.campaignIds],
  ).catch(() => [] as { sku_id: number }[]);
  const { targetPct } = await targetAcosForSkus(skus.map((s) => s.sku_id), now);
  const [stats] = await query<{ clicks: number; orders: number; sales: number }>(
    `SELECT coalesce(sum(d.clicks), 0)::int AS clicks, coalesce(sum(d.orders), 0)::int AS orders, coalesce(sum(d.sales), 0)::bigint AS sales
       FROM core.ad_campaign_daily d JOIN core.ad_campaigns c ON c.campaign_id = d.campaign_id
      WHERE c.ad_product = 'sp' AND d.metric_date >= $1::date - 30`,
    [todayJst(now)],
  );
  // 実績が少なければ、いちばん安い機種の定価 × 成約率（なければ1%）× 目標の ACOS で仮の上限を付ける（追加設計書 4章：上限なしにしない）
  const [cheap] = await query<{ price: number | null }>(`SELECT min(list_price)::int AS price FROM core.skus WHERE id = ANY($1) AND list_price > 0`, [skus.map((s) => s.sku_id)]);
  const maxBid =
    maxCpc({ clicks: stats.clicks, orders: stats.orders, sales: Number(stats.sales) }, targetPct) ??
    cpcCap({ clicks: 0, orders: 0, sales: 0 }, targetPct, { price: cheap?.price ?? null, groupCvr: conversionRate(stats) })?.cap ??
    null;
  try {
    await withActor({ kind: "user", userId }, async (c) => {
      const r = await c.query<{ id: number }>(
        `INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, max_bid, approved_by)
         VALUES ('active', $1, $2, $3, $4, $5, $6) RETURNING id`,
        [v.peakStart, v.peakEnd, v.minPct, v.maxPct, maxBid, userId],
      );
      for (const id of v.campaignIds) await c.query(`INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) VALUES ($1, $2)`, [r.rows[0].id, id]);
    });
  } catch {
    return { ok: false, message: "もう動いている自動運用があります。先に止めてください。" };
  }
  return {
    ok: true,
    message: `自動運用を始めました（${v.campaignIds.length}キャンペーン、夜 ${v.peakStart}〜${v.peakEnd}時、基本の入札の ${v.minPct}〜${v.maxPct}%${maxBid ? `、1クリックの上限 ${maxBid}円` : ""}）。次の毎時の処理から入札が変わります。`,
  };
}

/** 止める（代表）。自動で変えた入札を、基本の入札に戻す */
export async function stopPacing(userId: number, config: AdsConfig | null = adsConfigFromEnv(), f: Fetch = fetch, now: Date = new Date()): Promise<{ ok: boolean; message: string }> {
  const rule = await activeRule();
  if (!rule) return { ok: false, message: "動いている自動運用はありません。" };
  await withActor({ kind: "user", userId }, (c) =>
    c.query(`UPDATE core.ad_pacing_rules SET status = 'stopped', stopped_by = $2, stopped_at = now() WHERE id = $1 AND status = 'active'`, [rule.id, userId]),
  );
  const back = await query<{ target_id: string; campaign_id: string; base_bid: number }>(
    `SELECT target_id, campaign_id, base_bid FROM core.ad_pacing_bases WHERE rule_id = $1 AND last_bid IS NOT NULL AND last_bid <> base_bid ORDER BY campaign_id, target_id`,
    [rule.id],
  );
  if (back.length === 0) return { ok: true, message: "自動運用を止めました。" };
  if (!config) return { ok: true, message: "自動運用を止めました（この環境では入札を戻せません）。" };
  const access = await getAdsAccess(config, { kind: "user", userId }, f);
  if (!access.ok || !access.profileId) return { ok: true, message: `自動運用を止めました。入札を基本に戻せませんでした（${access.ok ? "プロフィールがない" : access.error}）。` };
  const call = { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId };
  let restored = 0;
  let error: string | null = null;
  for (let i = 0; i < back.length; i += 100) {
    const chunk = back.slice(i, i + 100);
    try {
      const body = await updateTargets(call, "sp", { targets: chunk.map((b) => ({ targetId: b.target_id, bid: { bid: b.base_bid } })) }, f);
      const done = new Set(okTargetIds(body, chunk.map((b) => b.target_id)));
      await withActor({ kind: "user", userId }, async (c) => {
        for (const b of chunk.filter((x) => done.has(x.target_id))) {
          await c.query(`UPDATE core.ad_targets SET bid = $2 WHERE target_id = $1`, [b.target_id, b.base_bid]);
        }
      });
      restored += done.size;
      if (done.size < chunk.length) error = updateResult("sp", body).ok ? "一部を戻せませんでした" : (updateResult("sp", body) as { error: string }).error;
    } catch (e) {
      error = e instanceof AdsError ? e.message : "広告 API につながりませんでした";
    }
  }
  const { hour } = jstHourMinute(now);
  await withActor({ kind: "user", userId }, async (c) => {
    for (const campaignId of [...new Set(back.map((b) => b.campaign_id))]) {
      await c.query(
        `INSERT INTO core.ad_auto_changes (rule_id, campaign_id, hour_jst, multiplier_pct, targets_changed, reason, ok, error) VALUES ($1, $2, $3, 100, $4, $5, $6, $7)`,
        [rule.id, campaignId, hour, back.filter((b) => b.campaign_id === campaignId).length, "自動運用を止めたので、基本の入札に戻す", error === null, error],
      );
    }
  });
  return { ok: error === null, message: `自動運用を止め、入札を基本に戻しました（${restored}/${back.length}）${error ? `。戻せなかったもの：${error}` : ""}。` };
}

// ---------- 画面 ----------

export type PacingView = {
  rule: (ActiveRule & { approvedAt: Date }) | null;
  campaigns: { campaignId: string; name: string; dailyBudget: number | null; usagePct: number | null; usageAt: Date | null; lastPct: number | null }[];
  changes: { at: Date; campaignName: string; hour: number; usagePct: number | null; pct: number; targets: number; reason: string; ok: boolean; error: string | null }[];
  spCampaigns: { campaignId: string; name: string; dailyBudget: number | null }[];
  hourly: { campaignId: string; hour: number; usagePct: number }[];
};

export async function pacingView(now: Date = new Date()): Promise<PacingView> {
  const rule = await activeRule();
  const [approved] = rule ? await query<{ approved_at: Date }>(`SELECT approved_at FROM core.ad_pacing_rules WHERE id = $1`, [rule.id]) : [];
  const ids = rule?.campaignIds ?? [];
  const [campaigns, changes, spCampaigns, hourly] = await Promise.all([
    query<{ campaign_id: string; name: string; daily_budget: number | null; usage_pct: number | null; usage_at: Date | null; last_pct: number | null }>(
      `SELECT c.campaign_id, c.name, c.daily_budget::int AS daily_budget,
              u.usage_pct::float AS usage_pct, u.captured_at AS usage_at,
              (SELECT multiplier_pct FROM core.ad_auto_changes a WHERE a.campaign_id = c.campaign_id ORDER BY a.at DESC LIMIT 1) AS last_pct
         FROM core.ad_campaigns c
         LEFT JOIN LATERAL (SELECT usage_pct, captured_at FROM core.ad_budget_usage b WHERE b.campaign_id = c.campaign_id ORDER BY captured_at DESC LIMIT 1) u ON true
        WHERE c.campaign_id = ANY($1) ORDER BY c.name`,
      [ids],
    ),
    query<{ at: Date; name: string; hour_jst: number; usage_pct: number | null; multiplier_pct: number; targets_changed: number; reason: string; ok: boolean; error: string | null }>(
      `SELECT a.at, c.name, a.hour_jst, a.usage_pct::float AS usage_pct, a.multiplier_pct, a.targets_changed, a.reason, a.ok, a.error
         FROM core.ad_auto_changes a JOIN core.ad_campaigns c ON c.campaign_id = a.campaign_id ORDER BY a.at DESC LIMIT 30`,
    ),
    query<{ campaign_id: string; name: string; daily_budget: number | null }>(
      `SELECT campaign_id, name, daily_budget::int AS daily_budget FROM core.ad_campaigns WHERE ad_product = 'sp' AND upper(state) = 'ENABLED' ORDER BY name`,
    ),
    // 今日（日本時間）の時間ごとの使い具合（その時間に読んだ最後の値）
    query<{ campaign_id: string; hour: number; usage_pct: number }>(
      `SELECT DISTINCT ON (campaign_id, hour) campaign_id, hour, usage_pct::float AS usage_pct
         FROM (SELECT campaign_id, extract(hour FROM captured_at AT TIME ZONE 'Asia/Tokyo')::int AS hour, usage_pct, captured_at
                 FROM core.ad_budget_usage
                WHERE campaign_id = ANY($1) AND (captured_at AT TIME ZONE 'Asia/Tokyo')::date = $2::date) x
        ORDER BY campaign_id, hour, captured_at DESC`,
      [ids, todayJst(now)],
    ),
  ]);
  return {
    rule: rule && approved ? { ...rule, approvedAt: approved.approved_at } : null,
    campaigns: campaigns.map((c) => ({ campaignId: c.campaign_id, name: c.name, dailyBudget: c.daily_budget, usagePct: c.usage_pct, usageAt: c.usage_at, lastPct: c.last_pct })),
    changes: changes.map((x) => ({ at: x.at, campaignName: x.name, hour: x.hour_jst, usagePct: x.usage_pct, pct: x.multiplier_pct, targets: x.targets_changed, reason: x.reason, ok: x.ok, error: x.error })),
    spCampaigns: spCampaigns.map((c) => ({ campaignId: c.campaign_id, name: c.name, dailyBudget: c.daily_budget })),
    hourly: hourly.map((h) => ({ campaignId: h.campaign_id, hour: h.hour, usagePct: h.usage_pct })),
  };
}
