import { isComponentOnlyTerm, partModelTokens } from "@/lib/amazon-ads/judge-calc";

// 部品の名前だけの検索語句を、その部品の小物の出品のキーワード候補に回す（広告運用 追加設計書 14章）。計算だけ。
//   ・PC の広告で、部品の名前だけの語句（例「rtx 5070 価格」）は PC を買う人の検索ではないので、PC では除外を提案している
//   ・同じ型番を名前に含む小物の機種があれば、その小物の広告のキーワード候補として見せる（自動では足さない）

export type TermStat = { term: string; clicks: number; impressions: number; orders: number };
export type PartsSku = { id: number; code: string; name: string };
export type RouteCandidate = { term: string; clicks: number; impressions: number; tokens: string[]; skus: PartsSku[]; already: boolean };

const norm = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function routeComponentTerms(
  terms: TermStat[],
  modelTokens: string[],
  protect: string[],
  partsSkus: PartsSku[],
  existingKeywords: Set<string> = new Set(),
): RouteCandidate[] {
  const skuTokens = partsSkus.map((s) => ({ sku: s, tokens: new Set(partModelTokens([s.name, s.code])) }));
  const byTerm = new Map<string, TermStat>();
  for (const t of terms) {
    const k = norm(t.term);
    const p = byTerm.get(k) ?? { term: k, clicks: 0, impressions: 0, orders: 0 };
    byTerm.set(k, { term: k, clicks: p.clicks + t.clicks, impressions: p.impressions + t.impressions, orders: p.orders + t.orders });
  }
  const out: RouteCandidate[] = [];
  for (const t of byTerm.values()) {
    if (!isComponentOnlyTerm(t.term, modelTokens, protect)) continue;
    const compact = t.term.replace(/\s+/g, "");
    const tokens = modelTokens.filter((m) => compact.includes(m));
    const skus = skuTokens.filter((s) => tokens.some((m) => s.tokens.has(m))).map((s) => s.sku);
    if (skus.length === 0) continue;
    out.push({ term: t.term, clicks: t.clicks, impressions: t.impressions, tokens, skus, already: existingKeywords.has(t.term) });
  }
  return out.sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions || (a.term < b.term ? -1 : 1));
}
