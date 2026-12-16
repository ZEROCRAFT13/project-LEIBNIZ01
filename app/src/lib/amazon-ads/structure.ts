import "server-only";
import type { AdProduct } from "@/lib/amazon-ads/calc";
import { AdsError, listSd, queryV1, type Fetch } from "@/lib/amazon-ads/client";
import {
  parseSdAdGroups,
  parseSdCampaigns,
  parseSdProductAds,
  parseSdTargets,
  parseV1AdGroups,
  parseV1Ads,
  parseV1Campaigns,
  parseV1Targets,
  SD_PAGE,
  v1QueryBody,
  type AdGroupInfo,
  type AdInfo,
  type CampaignInfo,
  type StructureCounts,
  type TargetInfo,
  type V1Resource,
} from "@/lib/amazon-ads/structure-calc";
import { withActor, type Actor } from "@/lib/db";

// 広告の中身を読んで写す（仕様書 F14）。読むだけで、広告の設定は変えない。
//   ・SP・SB は Ads API v1、SD は従来の SD の API。種類ごとに読み、読めない種類（使っていない・権限がない）は飛ばす
//   ・その種類を最後まで読めたときだけ、見えなくなったもの（アーカイブ・削除）を ARCHIVED にする（途中で失敗したら消さない）

type Call = { accessToken: string; clientId: string; profileId: string };
const MAX_PAGES = 50;

type Structure = { campaigns: CampaignInfo[]; adGroups: AdGroupInfo[]; ads: AdInfo[]; targets: TargetInfo[]; skipped: number };

async function readV1(call: Call, product: "sp" | "sb", f: Fetch): Promise<Structure> {
  const all = async <T,>(resource: V1Resource, key: string, parse: (list: unknown) => { rows: T[]; skipped: number }) => {
    const rows: T[] = [];
    let skipped = 0;
    let next: string | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const r = await queryV1(call, resource, v1QueryBody(product, resource, next), f);
      const p = parse(r[key]);
      rows.push(...p.rows);
      skipped += p.skipped;
      next = typeof r.nextToken === "string" && r.nextToken !== "" ? r.nextToken : null;
      if (!next) break;
    }
    return { rows, skipped };
  };
  const c = await all("campaigns", "campaigns", (l) => parseV1Campaigns(l, product));
  const g = await all("adGroups", "adGroups", parseV1AdGroups);
  const a = await all("ads", "ads", parseV1Ads);
  const t = await all("targets", "targets", parseV1Targets);
  return { campaigns: c.rows, adGroups: g.rows, ads: a.rows, targets: t.rows, skipped: c.skipped + g.skipped + a.skipped + t.skipped };
}

async function readSd(call: Call, f: Fetch): Promise<Structure> {
  const all = async <T,>(resource: "campaigns" | "adGroups" | "productAds" | "targets", parse: (list: unknown) => { rows: T[]; skipped: number }) => {
    const rows: T[] = [];
    let skipped = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const list = await listSd(call, resource, page * SD_PAGE, SD_PAGE, f);
      const p = parse(list);
      rows.push(...p.rows);
      skipped += p.skipped;
      if (list.length < SD_PAGE) break;
    }
    return { rows, skipped };
  };
  const c = await all("campaigns", parseSdCampaigns);
  const g = await all("adGroups", parseSdAdGroups);
  const a = await all("productAds", parseSdProductAds);
  const t = await all("targets", parseSdTargets);
  return { campaigns: c.rows, adGroups: g.rows, ads: a.rows, targets: t.rows, skipped: c.skipped + g.skipped + a.skipped + t.skipped };
}

async function save(actor: Actor, product: AdProduct, s: Structure): Promise<StructureCounts> {
  return withActor(actor, async (c) => {
    const started = (await c.query<{ t: Date }>(`SELECT now() AS t`)).rows[0].t;
    for (const x of s.campaigns) {
      await c.query(
        `INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, delivery_status, targeting, cost_type, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (campaign_id) DO UPDATE SET ad_product = $2, name = $3, state = $4, daily_budget = coalesce($5, core.ad_campaigns.daily_budget),
                delivery_status = $6, targeting = $7, cost_type = $8, synced_at = now(), updated_at = now()`,
        [x.campaignId, product, x.name, x.state, x.dailyBudget, x.deliveryStatus, x.targeting, x.costType],
      );
    }
    // 親のキャンペーンが写っていないもの（アーカイブ済みのキャンペーンの下など）は飛ばす
    const known = new Set(
      (await c.query<{ id: string }>(`SELECT campaign_id AS id FROM core.ad_campaigns WHERE campaign_id = ANY($1)`, [
        [...new Set([...s.adGroups, ...s.ads, ...s.targets].map((x) => x.campaignId))],
      ])).rows.map((r) => r.id),
    );
    let skipped = s.skipped;
    let groups = 0;
    for (const g of s.adGroups) {
      if (!known.has(g.campaignId)) {
        skipped += 1;
        continue;
      }
      await c.query(
        `INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid, synced_at) VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (ad_group_id) DO UPDATE SET campaign_id = $2, ad_product = $3, name = $4, state = $5, default_bid = $6, synced_at = now()`,
        [g.adGroupId, g.campaignId, product, g.name, g.state, g.defaultBid],
      );
      groups += 1;
    }
    let ads = 0;
    for (const a of s.ads) {
      if (!known.has(a.campaignId)) {
        skipped += 1;
        continue;
      }
      await c.query(
        `INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins, seller_skus, synced_at) VALUES ($1, $2, $3, $4, $5, $6, $7, now())
         ON CONFLICT (ad_id) DO UPDATE SET ad_group_id = $2, campaign_id = $3, ad_product = $4, state = $5, asins = $6, seller_skus = $7, synced_at = now()`,
        [a.adId, a.adGroupId, a.campaignId, product, a.state, a.asins, a.sellerSkus],
      );
      ads += 1;
    }
    let targets = 0;
    for (const t of s.targets) {
      if (!known.has(t.campaignId)) {
        skipped += 1;
        continue;
      }
      await c.query(
        `INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, negative, match_type, expression, state, bid, synced_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now())
         ON CONFLICT (target_id) DO UPDATE SET campaign_id = $2, ad_group_id = $3, ad_product = $4, level = $5, target_type = $6, negative = $7,
                match_type = $8, expression = $9, state = $10, bid = $11, synced_at = now()`,
        [t.targetId, t.campaignId, t.adGroupId, product, t.level, t.targetType, t.negative, t.matchType, t.expression, t.state, t.bid],
      );
      targets += 1;
    }
    // 最後まで読めたので、今回見えなかったもの（アーカイブ・削除）を ARCHIVED にする
    for (const table of ["core.ad_targets", "core.ad_ads", "core.ad_groups"]) {
      await c.query(`UPDATE ${table} SET state = 'ARCHIVED' WHERE ad_product = $1 AND synced_at < $2 AND state <> 'ARCHIVED'`, [product, started]);
    }
    await c.query(
      `UPDATE core.ad_campaigns SET state = 'ARCHIVED', updated_at = now()
        WHERE ad_product = $1 AND (synced_at IS NULL OR synced_at < $2) AND coalesce(upper(state), '') <> 'ARCHIVED'`,
      [product, started],
    );
    return { campaigns: s.campaigns.length, adGroups: groups, ads, targets, skipped };
  });
}

export type StructureSummary = { counts: Partial<Record<AdProduct, StructureCounts>>; unavailable: { product: AdProduct; error: string }[] };

/** SP・SB・SD の中身を読み直す。SP が読めなければ投げる（つなぎ直しなど）。SB・SD は飛ばして記録 */
export async function syncAdStructure(call: Call, actor: Actor, f: Fetch = fetch): Promise<StructureSummary> {
  const out: StructureSummary = { counts: {}, unavailable: [] };
  for (const product of ["sp", "sb", "sd"] as const) {
    let s: Structure;
    try {
      s = product === "sd" ? await readSd(call, f) : await readV1(call, product, f);
    } catch (e) {
      if (product === "sp" || !(e instanceof AdsError) || e.needsReauth) throw e;
      out.unavailable.push({ product, error: e.message.slice(0, 200) });
      continue;
    }
    out.counts[product] = await save(actor, product, s);
  }
  return out;
}
