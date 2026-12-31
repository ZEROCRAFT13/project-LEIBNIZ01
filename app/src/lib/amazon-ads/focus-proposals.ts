import "server-only";
import type { AdProduct } from "@/lib/amazon-ads/calc";
import { ownKeywords, rivalKeywords, rivalsFor, type Purpose } from "@/lib/amazon-ads/focus-calc";
import { seriesKeysOfSkus } from "@/lib/amazon-ads/policy";
import { listRivals } from "@/lib/amazon-ads/rivals";
import { customerBrandName } from "@/lib/brand";
import { query } from "@/lib/db";

// 自社商品と想定敵の広告を、出品と登録に合わせて保つ案（仕様書 F14）。案を作るだけで、反映は代表が承認したとき（ルール4）。
//   ・自社商品への広告：狙う先にない自社の出品・シリーズ名を足す
//   ・想定敵への広告：狙う先にない「当てる相手」を足す
//   ・オート：「当てない相手」の商品（ASIN）を除外する
//   ・一度見送った案は、もう出さない。1つの広告に1回20件まで（残りは次の日に出る）

export type FocusCandidate = {
  kind: "product_add" | "product_negative" | "keyword_add";
  adProduct: AdProduct;
  campaignId: string;
  adGroupId: string;
  keyword: string;
  matchType: string;
  currentValue: null;
  proposedValue: number | null;
  reason: string;
  basis: Record<string, unknown>;
};
const PER_CAMPAIGN = 20;
const MAX_TARGETS = 200;
const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

/** 目的のある広告（自社商品・想定敵）：キャンペーン → 目的 */
export async function campaignPurposes(): Promise<Map<string, Purpose>> {
  const rows = await query<{ campaign_id: string; purpose: Purpose }>(`SELECT campaign_id, purpose FROM core.ad_campaign_drafts WHERE purpose IS NOT NULL AND campaign_id IS NOT NULL`);
  return new Map(rows.map((r) => [r.campaign_id, r.purpose]));
}

/** 登録した「当てる相手」のブランド名（関係のない語句として除外しないため） */
export async function rivalBrandWords(): Promise<string[]> {
  return (await listRivals()).filter((r) => r.kind === "brand" && r.stance === "target").map((r) => r.value);
}

export async function focusCandidates(active: (campaignId: string) => boolean): Promise<FocusCandidate[]> {
  const [groups, targets, rejected, rivals, keyOfSku, own] = await Promise.all([
    query<{ campaign_id: string; ad_group_id: string; default_bid: number | null; purpose: Purpose | null; targeting: string; skus: { id: number; kind: string }[] | null }>(
      `SELECT g.campaign_id, g.ad_group_id, coalesce(d.default_bid, g.default_bid)::int AS default_bid, d.purpose, coalesce(d.targeting, c.targeting) AS targeting,
              (SELECT json_agg(DISTINCT jsonb_build_object('id', k.id, 'kind', k.kind)) FROM core.ad_ads a JOIN core.amazon_listings l ON l.asin = ANY(a.asins) JOIN core.skus k ON k.id = l.sku_id
                WHERE a.ad_group_id = g.ad_group_id AND a.state <> 'ARCHIVED') AS skus
         FROM core.ad_groups g JOIN core.ad_campaigns c ON c.campaign_id = g.campaign_id
         LEFT JOIN core.ad_campaign_drafts d ON d.campaign_id = c.campaign_id AND d.ad_group_id = g.ad_group_id AND d.purpose IS NOT NULL
        WHERE g.ad_product = 'sp' AND g.state = 'ENABLED' AND upper(c.state) = 'ENABLED' AND c.synced_at IS NOT NULL AND (d.purpose IS NOT NULL OR c.targeting = 'auto')
        ORDER BY g.ad_group_id`,
    ),
    query<{ ad_group_id: string; expression: string; negative: boolean }>(
      `SELECT ad_group_id, expression, negative FROM core.ad_targets WHERE ad_product = 'sp' AND ad_group_id IS NOT NULL AND target_type IN ('product', 'keyword') AND state <> 'ARCHIVED'`,
    ),
    query<{ kind: string; ad_group_id: string; keyword: string }>(
      `SELECT DISTINCT kind, ad_group_id, keyword FROM core.ad_change_proposals WHERE status IN ('rejected', 'failed') AND kind IN ('product_add', 'product_negative', 'keyword_add') AND ad_group_id IS NOT NULL`,
    ),
    listRivals(),
    seriesKeysOfSkus(),
    query<{ asin: string; code: string; kind: string; series: string | null }>(
      `SELECT DISTINCT ON (upper(l.asin)) upper(l.asin) AS asin, k.code, k.kind, s.name AS series FROM core.amazon_listings l JOIN core.skus k ON k.id = l.sku_id
         LEFT JOIN core.listing_children ch ON ch.sku_id = k.id LEFT JOIN core.listing_series s ON s.id = ch.series_id
        WHERE l.active AND upper(l.asin) ~ '^B0[0-9A-Z]{8}$' ORDER BY upper(l.asin), l.id`,
    ),
  ]);
  const have = new Set(targets.map((t) => `${t.negative ? "neg" : "pos"}:${t.ad_group_id}:${norm(t.expression)}`));
  const count = new Map<string, number>();
  for (const t of targets) if (!t.negative) count.set(t.ad_group_id, (count.get(t.ad_group_id) ?? 0) + 1);
  const seen = new Set(rejected.map((r) => `${r.kind}:${r.ad_group_id}:${norm(r.keyword)}`));
  const out: FocusCandidate[] = [];
  for (const g of groups) {
    const skus = g.skus ?? [];
    if (!active(g.campaign_id) || skus.length === 0) continue;
    const kinds = new Set(skus.map((s) => s.kind));
    const set = rivalsFor(rivals, skus.map((s) => keyOfSku.get(Number(s.id))).filter((k): k is string => !!k));
    const list: { kind: FocusCandidate["kind"]; value: string; reason: string }[] = [];
    if (g.purpose === null) for (const a of set.avoidAsins) list.push({ kind: "product_negative", value: a, reason: `${a} は「当てない相手」に登録した商品です。オートでこの商品のページに広告を出さないように、除外する案です。` });
    else if (g.targeting === "product" && g.purpose === "own") {
      for (const o of own.filter((x) => kinds.has(x.kind))) list.push({ kind: "product_add", value: o.asin, reason: `自社の出品 ${o.code}（${o.asin}）が、自社商品への広告の狙う先に入っていません。足す案です。` });
    } else if (g.targeting === "product")
      for (const a of set.asins) list.push({ kind: "product_add", value: a.asin, reason: `「当てる相手」に登録した ${a.label || a.asin}（${a.asin}）が、狙う先に入っていません。足す案です。` });
    else {
      const words = g.purpose === "own" ? ownKeywords(customerBrandName(), [...new Set(own.filter((x) => kinds.has(x.kind) && x.series).map((x) => x.series!))]) : rivalKeywords(set.brands);
      for (const w of words) list.push({ kind: "keyword_add", value: w.keyword, reason: `${g.purpose === "own" ? "自社の名前" : "「当てる相手」の名前"}の検索「${w.keyword}」が、キーワードに入っていません。完全一致で足す案です。` });
    }
    const adding = g.purpose !== null;
    const room = adding ? Math.min(PER_CAMPAIGN, MAX_TARGETS - (count.get(g.ad_group_id) ?? 0)) : PER_CAMPAIGN;
    // 広告する商品が1つだけなら、その商品のページは狙えない
    const only = g.purpose === "own" && skus.length === 1 ? await advertisedAsins(g.ad_group_id) : [];
    list
      .filter((x) => !have.has(`${adding ? "pos" : "neg"}:${g.ad_group_id}:${norm(x.value)}`) && !seen.has(`${x.kind}:${g.ad_group_id}:${norm(x.value)}`) && !(only.length === 1 && only[0] === x.value))
      .slice(0, Math.max(0, room))
      .forEach((x) =>
        out.push({
          kind: x.kind, adProduct: "sp", campaignId: g.campaign_id, adGroupId: g.ad_group_id, keyword: x.value, matchType: x.kind === "keyword_add" ? "EXACT" : "PRODUCT_EXACT",
          currentValue: null, proposedValue: adding ? Math.max(2, g.default_bid ?? 2) : null, reason: x.reason, basis: { focus: g.purpose ?? "avoid" },
        }),
      );
  }
  return out;
}

async function advertisedAsins(adGroupId: string): Promise<string[]> {
  return (await query<{ a: string }>(`SELECT DISTINCT upper(x) AS a FROM core.ad_ads, unnest(asins) x WHERE ad_group_id = $1 AND state <> 'ARCHIVED'`, [adGroupId])).map((r) => r.a);
}
