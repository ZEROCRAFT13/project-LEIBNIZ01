// キーワード・ターゲットごと、検索語句ごとの実績のレポート（レポート v3。仕様書 F14：入札とキーワードの変更案の材料）。DB を使わない。
//   ・14日ぶんをまとめて1行（timeUnit SUMMARY）。1日1回頼む
//   ・SP はクリックから14日の売上（sales14d など）、SB・SD はその広告の決まりの期間（sales など）
//   ・SD には検索語句のレポートがない
//   ・ターゲットの ID は、SP・SB は keywordId（キーワードも商品ターゲットも）、SD は targetingId
import type { AdProduct } from "@/lib/amazon-ads/calc";
import { brandAscii } from "@/lib/brand";

export type DetailKind = "targeting" | "search_terms";
export const DETAIL_KINDS: { product: AdProduct; kind: DetailKind }[] = [
  { product: "sp", kind: "targeting" },
  { product: "sp", kind: "search_terms" },
  { product: "sb", kind: "targeting" },
  { product: "sb", kind: "search_terms" },
  { product: "sd", kind: "targeting" },
];

type Def = { adProduct: string; reportTypeId: string; groupBy: string; columns: string[]; sales: string; purchases: string; units: string };
const metricsSp = ["impressions", "clicks", "cost", "sales14d", "purchases14d", "unitsSoldClicks14d"];
const metricsOther = ["impressions", "clicks", "cost", "sales", "purchases", "unitsSold"];
const DEF: Record<string, Def> = {
  "sp:targeting": {
    adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spTargeting", groupBy: "targeting",
    columns: ["campaignId", "adGroupId", "keywordId", "keyword", "matchType", "targeting", "keywordType", ...metricsSp],
    sales: "sales14d", purchases: "purchases14d", units: "unitsSoldClicks14d",
  },
  "sp:search_terms": {
    adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spSearchTerm", groupBy: "searchTerm",
    columns: ["campaignId", "adGroupId", "keywordId", "keyword", "matchType", "searchTerm", ...metricsSp],
    sales: "sales14d", purchases: "purchases14d", units: "unitsSoldClicks14d",
  },
  "sb:targeting": {
    adProduct: "SPONSORED_BRANDS", reportTypeId: "sbTargeting", groupBy: "targeting",
    columns: ["campaignId", "adGroupId", "keywordId", "keywordText", "matchType", "targetingExpression", "targetingType", ...metricsOther],
    sales: "sales", purchases: "purchases", units: "unitsSold",
  },
  "sb:search_terms": {
    adProduct: "SPONSORED_BRANDS", reportTypeId: "sbSearchTerm", groupBy: "searchTerm",
    columns: ["campaignId", "adGroupId", "keywordId", "keywordText", "matchType", "searchTerm", ...metricsOther],
    sales: "sales", purchases: "purchases", units: "unitsSold",
  },
  "sd:targeting": {
    adProduct: "SPONSORED_DISPLAY", reportTypeId: "sdTargeting", groupBy: "targeting",
    columns: ["campaignId", "adGroupId", "targetingId", "targetingExpression", "targetingText", ...metricsOther],
    sales: "sales", purchases: "purchases", units: "unitsSold",
  },
};

function def(product: AdProduct, kind: DetailKind): Def {
  const d = DEF[`${product}:${kind}`];
  if (!d) throw new Error("この種類のレポートはありません");
  return d;
}

/** 14日ぶんをまとめた1行ずつのレポートを頼む中身 */
export function detailReportRequest(product: AdProduct, kind: DetailKind, startDate: string, endDate: string) {
  const d = def(product, kind);
  return {
    name: `${brandAscii()} ${product.toUpperCase()} ${kind} ${startDate}..${endDate}`,
    startDate,
    endDate,
    configuration: {
      adProduct: d.adProduct,
      groupBy: [d.groupBy],
      columns: d.columns,
      reportTypeId: d.reportTypeId,
      timeUnit: "SUMMARY",
      format: "GZIP_JSON",
    },
  };
}

export type DetailRow = {
  campaignId: string;
  adGroupId: string | null;
  targetId: string | null;
  /** キーワード・ターゲットの中身（キーワードの文字、asin="B0…" など） */
  targetText: string;
  matchType: string | null;
  /** 検索語句（検索語句のレポートだけ） */
  searchTerm: string | null;
  impressions: number;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
  units: number;
};

const ID = /^[0-9]{1,30}$/;
const idOf = (v: unknown): string | null => {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
  return ID.test(s) ? s : null;
};
const num = (v: unknown, round: boolean): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : v == null ? 0 : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  return round ? Math.round(n) : Math.trunc(n);
};
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : null);

export function parseDetailReport(body: unknown, product: AdProduct, kind: DetailKind): { rows: DetailRow[]; skipped: number } {
  const d = def(product, kind);
  const rows: DetailRow[] = [];
  let skipped = 0;
  for (const r of Array.isArray(body) ? body : []) {
    const o = (r ?? {}) as Record<string, unknown>;
    const campaignId = idOf(o.campaignId);
    const targetText = text(o.keyword ?? o.keywordText ?? o.targetingText ?? o.targeting ?? o.targetingExpression, 500);
    const searchTerm = kind === "search_terms" ? text(o.searchTerm, 300) : null;
    const m = {
      impressions: num(o.impressions, false),
      clicks: num(o.clicks, false),
      cost: num(o.cost, true),
      sales: num(o[d.sales], true),
      orders: num(o[d.purchases], false),
      units: num(o[d.units], false),
    };
    if (!campaignId || !targetText || (kind === "search_terms" && !searchTerm) || Object.values(m).some((x) => x === null)) {
      skipped += 1;
      continue;
    }
    rows.push({
      campaignId,
      adGroupId: idOf(o.adGroupId),
      targetId: idOf(o.keywordId ?? o.targetingId),
      targetText,
      matchType: text(o.matchType ?? o.keywordType, 60),
      searchTerm,
      impressions: m.impressions!,
      clicks: m.clicks!,
      cost: m.cost!,
      sales: m.sales!,
      orders: m.orders!,
      units: m.units!,
    });
  }
  return { rows, skipped };
}
