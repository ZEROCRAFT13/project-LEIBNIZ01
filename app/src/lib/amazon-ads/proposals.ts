import "server-only";
import { adsConfigFromEnv, breakevenAcosPct, type AdProduct, type AdsConfig } from "@/lib/amazon-ads/calc";
import { AdsError, updateCampaign, type Fetch } from "@/lib/amazon-ads/client";
import { getAdsAccess } from "@/lib/amazon-ads/connection";
import {
  budgetProposal,
  campaignUpdateBody,
  parseRatioPct,
  stockProposal,
  targetAcosPct,
  updateResult,
  type ProposalKind,
} from "@/lib/amazon-ads/proposal-calc";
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

type Candidate = {
  kind: ProposalKind;
  adProduct: AdProduct;
  campaignId: string;
  currentValue: number | null;
  proposedValue: number | null;
  reason: string;
  basis: Record<string, unknown>;
};

export type GenerateSummary = { created: number; kept: number; expired: number };

/** 案を作り直す。当てはまらなくなった案は古くなったにする */
export async function generateProposals(actor: Actor = SYSTEM, now: Date = new Date()): Promise<GenerateSummary> {
  const today = todayJst(now);
  const from14 = addDays(today, -14);
  const from7 = addDays(today, -7);
  const [ratio, be] = await Promise.all([getTargetRatioPct(), breakevens(today)]);
  const campaigns = await query<{
    campaign_id: string;
    ad_product: AdProduct;
    state: string;
    daily_budget: number | null;
    cost14: number;
    sales14: number;
    orders14: number;
    last7: { d: string; cost: number }[] | null;
    skus: { id: number; code: string; sellable: number }[] | null;
    paused_by_stock: boolean;
  }>(
    `SELECT c.campaign_id, c.ad_product, upper(c.state) AS state, c.daily_budget::int AS daily_budget,
            coalesce(sum(d.cost) FILTER (WHERE d.metric_date >= $1), 0)::int AS cost14,
            coalesce(sum(d.sales) FILTER (WHERE d.metric_date >= $1), 0)::int AS sales14,
            coalesce(sum(d.orders) FILTER (WHERE d.metric_date >= $1), 0)::int AS orders14,
            (SELECT json_agg(json_build_object('d', x.metric_date, 'cost', x.cost)) FROM core.ad_campaign_daily x
              WHERE x.campaign_id = c.campaign_id AND x.metric_date >= $2 AND x.metric_date < $3) AS last7,
            (SELECT json_agg(DISTINCT jsonb_build_object('id', k.id, 'code', k.code, 'sellable',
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
  for (const c of campaigns) {
    const skus = c.skus ?? [];
    // 広告している機種の損益分岐のうち、いちばん低いもの（いちばん厳しい）。機種が分からなければ全体
    const known = skus.map((s) => be.bySku.get(s.id)).filter((x): x is number => typeof x === "number");
    const breakeven = known.length > 0 ? Math.min(...known) : be.overall;
    const target = targetAcosPct(breakeven, ratio);
    const stock = stockProposal({ state: c.state, skus: skus.map((s) => ({ code: s.code, sellable: Number(s.sellable) })), pausedByStockProposal: c.paused_by_stock });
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
    });
    if (b)
      cands.push({ kind: "budget", adProduct: c.ad_product, campaignId: c.campaign_id, currentValue: c.daily_budget, proposedValue: b.proposed, reason: b.reason, basis: { ...b.basis, ratioPct: ratio } });
  }

  return withActor(actor, async (c) => {
    const open = (
      await c.query<{ id: number; kind: ProposalKind; campaign_id: string; proposed_value: number | null }>(
        `SELECT id, kind, campaign_id, proposed_value FROM core.ad_change_proposals
          WHERE status = 'proposed' AND kind IN ('budget', 'pause', 'resume') FOR UPDATE`,
      )
    ).rows;
    const key = (k: string, id: string) => `${k}:${id}`;
    const want = new Map(cands.map((x) => [key(x.kind, x.campaignId), x]));
    const out: GenerateSummary = { created: 0, kept: 0, expired: 0 };
    const keep = new Set<string>();
    for (const o of open) {
      const w = want.get(key(o.kind, o.campaign_id));
      if (w && w.proposedValue === o.proposed_value) {
        keep.add(key(o.kind, o.campaign_id));
        out.kept += 1;
      } else {
        await c.query(`UPDATE core.ad_change_proposals SET status = 'expired', error = '作り直したときに当てはまらなくなった' WHERE id = $1`, [o.id]);
        out.expired += 1;
      }
    }
    for (const w of cands) {
      if (keep.has(key(w.kind, w.campaignId))) continue;
      await c.query(
        `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason, basis)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [w.kind, w.adProduct, w.campaignId, w.currentValue, w.proposedValue, w.reason, JSON.stringify(w.basis)],
      );
      out.created += 1;
    }
    await c.query(
      `INSERT INTO core.settings (key, value, description) VALUES ('ads_proposals_generated_on', to_jsonb($1::text), '広告の変更案を最後に作った日')
       ON CONFLICT (key) DO UPDATE SET value = to_jsonb($1::text)`,
      [today],
    );
    return out;
  });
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
  createdAt: Date;
  decidedAt: Date | null;
  decidedBy: string | null;
  error: string | null;
};

const SELECT_ROWS = `SELECT p.id, p.kind, p.ad_product AS "adProduct", p.campaign_id AS "campaignId", c.name AS "campaignName",
        p.current_value AS "currentValue", p.proposed_value AS "proposedValue", p.reason, p.status, p.created_at AS "createdAt",
        p.decided_at AS "decidedAt", u.display_name AS "decidedBy", p.error
   FROM core.ad_change_proposals p JOIN core.ad_campaigns c ON c.campaign_id = p.campaign_id
   LEFT JOIN core.users u ON u.id = p.decided_by`;

export async function listOpenProposals(): Promise<ProposalRow[]> {
  return query<ProposalRow>(`${SELECT_ROWS} WHERE p.status IN ('proposed', 'failed') ORDER BY p.status = 'failed' DESC, p.kind, p.id`);
}

export async function listRecentDecisions(limit = 30): Promise<ProposalRow[]> {
  return query<ProposalRow>(`${SELECT_ROWS} WHERE p.status IN ('applied', 'rejected', 'expired') ORDER BY coalesce(p.decided_at, p.created_at) DESC LIMIT $1`, [limit]);
}

export async function countOpenProposals(): Promise<number> {
  const [r] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.ad_change_proposals WHERE status IN ('proposed', 'failed')`);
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
    current_value: number | null;
    proposed_value: number | null;
    status: string;
    state: string | null;
    daily_budget: number | null;
  }>(
    `SELECT p.kind, p.ad_product, p.campaign_id, p.current_value, p.proposed_value, p.status, upper(c.state) AS state, c.daily_budget::int AS daily_budget
       FROM core.ad_change_proposals p JOIN core.ad_campaigns c ON c.campaign_id = p.campaign_id WHERE p.id = $1`,
    [id],
  );
  if (!p || !["proposed", "failed"].includes(p.status)) return { ok: false, message: "この案はもう決まっています。画面を読み直してください。" };
  if (!["budget", "pause", "resume"].includes(p.kind)) return { ok: false, message: "この種類の案は、まだ反映できません。" };
  if (!config) return { ok: false, message: "この環境では広告 API を使えません（本番だけ）。" };

  const stale =
    (p.kind === "budget" && p.daily_budget !== p.current_value) || (p.kind === "pause" && p.state !== "ENABLED") || (p.kind === "resume" && p.state !== "PAUSED");
  if (stale) {
    await withActor(actor, (c) =>
      c.query(`UPDATE core.ad_change_proposals SET status = 'expired', error = '広告の設定が案を作ったときから変わっていた' WHERE id = $1 AND status = 'proposed'`, [id]),
    );
    return { ok: false, message: "広告の設定が案を作ったときから変わっていたので、反映しませんでした（案は古くなったにしました）。" };
  }

  const access = await getAdsAccess(config, actor, f);
  if (!access.ok) return { ok: false, message: access.error };
  if (!access.profileId) return { ok: false, message: "広告のプロフィール（ストア）を選んでいません。設定 → Amazon 広告で選んでください。" };
  const change = p.kind === "budget" ? { dailyBudget: p.proposed_value! } : { state: p.kind === "pause" ? ("PAUSED" as const) : ("ENABLED" as const) };
  let result: { ok: true } | { ok: false; error: string };
  try {
    const body = await updateCampaign(
      { accessToken: access.accessToken, clientId: config.clientId, profileId: access.profileId },
      p.ad_product,
      campaignUpdateBody(p.ad_product, p.campaign_id, change),
      f,
    );
    result = updateResult(p.ad_product, body);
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
    if (p.kind === "budget") await c.query(`UPDATE core.ad_campaigns SET daily_budget = $2, updated_at = now() WHERE campaign_id = $1`, [p.campaign_id, p.proposed_value]);
    else await c.query(`UPDATE core.ad_campaigns SET state = $2, updated_at = now() WHERE campaign_id = $1`, [p.campaign_id, change.state]);
    return { ok: true, message: "広告に反映しました。" };
  });
}
