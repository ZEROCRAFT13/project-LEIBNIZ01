import "server-only";
import { addDays } from "@/lib/amazon-ads/calc";
import { campaignGroups } from "@/lib/amazon-ads/cap";
import { routeComponentTerms, type RouteCandidate } from "@/lib/amazon-ads/component-route-calc";
import { partModelTokens } from "@/lib/amazon-ads/judge-calc";
import { brandName } from "@/lib/brand";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";

/** PC の広告に来た部品の名前だけの検索語句（直近90日）と、それを回せる小物の機種。読むだけ */
export async function componentTermCandidates(now: Date = new Date()): Promise<RouteCandidate[]> {
  const today = todayJst(now);
  const [terms, models, skus, kws, groups] = await Promise.all([
    query<{ campaign_id: string; term: string; clicks: number; impressions: number; orders: number }>(
      `SELECT campaign_id, search_term AS term, sum(clicks)::int AS clicks, sum(impressions)::int AS impressions, sum(orders)::int AS orders
         FROM core.ad_search_term_daily WHERE metric_date >= $1::date
        GROUP BY campaign_id, search_term`,
      [addDays(today, -90)],
    ),
    query<{ name: string; model_no: string }>(`SELECT name, model_no FROM core.part_models WHERE active AND category IN ('cpu', 'gpu')`),
    query<{ id: number; code: string; name: string }>(`SELECT id::int, code, name FROM core.skus WHERE active AND kind = 'parts' ORDER BY id`),
    query<{ expression: string }>(`SELECT DISTINCT expression FROM core.ad_targets WHERE target_type = 'keyword' AND NOT negative AND state <> 'ARCHIVED'`),
    campaignGroups(),
  ]);
  const pcTerms = terms.filter((t) => (groups.get(t.campaign_id) ?? "pc") === "pc");
  const tokens = partModelTokens(models.flatMap((m) => [m.name, m.model_no]));
  const existing = new Set(kws.map((k) => k.expression.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim()));
  return routeComponentTerms(pcTerms, tokens, [brandName()], skus, existing).slice(0, 50);
}
