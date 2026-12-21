// 広告の実績を日ごとの行で読むレポート（レポート v3。広告運用 追加設計書 10章。仕様書 F14）。DB を使わない。
//   ・timeUnit DAILY。1回の依頼は31日まで。1日1回きのうまでの14日を読み直し、はじめはさかのぼれる分（60日）を取り直す
//   ・SP はクリックから14日の売上（sales14d など）、SB・SD はその広告の決まりの期間（sales など）
//   ・購入商品は「広告した商品と別の商品が買われた分」（…OtherSku14d）
import { addDays, type AdProduct } from "@/lib/amazon-ads/calc";
import { brandAscii } from "@/lib/brand";

export type DailyKind = "targeting_daily" | "search_terms_daily" | "advertised_product" | "purchased_product";
export const DAILY_KINDS: { product: AdProduct; kind: DailyKind }[] = [
  { product: "sp", kind: "targeting_daily" },
  { product: "sp", kind: "search_terms_daily" },
  { product: "sp", kind: "advertised_product" },
  { product: "sp", kind: "purchased_product" },
  { product: "sb", kind: "targeting_daily" },
  { product: "sb", kind: "search_terms_daily" },
  { product: "sd", kind: "targeting_daily" },
];

/** はじめに取り直す日数（購入商品が60日しかさかのぼれないので、それに合わせる） */
export const BACKFILL_DAYS = 60;
/** 1回の依頼の最大の日数 */
export const MAX_RANGE_DAYS = 31;
/** これより古い行は消す */
export const KEEP_DAYS = 400;

type Def = { adProduct: string; reportTypeId: string; groupBy: string; columns: string[] };
const metricsSp = ["impressions", "clicks", "cost", "sales14d", "purchases14d", "unitsSoldClicks14d"];
const metricsOther = ["impressions", "clicks", "cost", "sales", "purchases", "unitsSold"];
const DEF: Record<string, Def> = {
  "sp:targeting_daily": {
    adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spTargeting", groupBy: "targeting",
    columns: ["date", "campaignId", "adGroupId", "keywordId", "keyword", "matchType", "targeting", "keywordType", ...metricsSp],
  },
  "sp:search_terms_daily": {
    adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spSearchTerm", groupBy: "searchTerm",
    columns: ["date", "campaignId", "adGroupId", "keywordId", "keyword", "matchType", "searchTerm", ...metricsSp],
  },
  "sp:advertised_product": {
    adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spAdvertisedProduct", groupBy: "advertiser",
    columns: ["date", "campaignId", "adGroupId", "adId", "advertisedAsin", "advertisedSku", ...metricsSp, "attributedSalesSameSku14d", "purchasesSameSku14d"],
  },
  "sp:purchased_product": {
    adProduct: "SPONSORED_PRODUCTS", reportTypeId: "spPurchasedProduct", groupBy: "asin",
    columns: ["date", "campaignId", "adGroupId", "keywordId", "matchType", "advertisedAsin", "advertisedSku", "purchasedAsin",
      "purchasesOtherSku14d", "unitsSoldOtherSku14d", "salesOtherSku14d"],
  },
  "sb:targeting_daily": {
    adProduct: "SPONSORED_BRANDS", reportTypeId: "sbTargeting", groupBy: "targeting",
    columns: ["date", "campaignId", "adGroupId", "keywordId", "keywordText", "matchType", "targetingExpression", "targetingType", ...metricsOther],
  },
  "sb:search_terms_daily": {
    adProduct: "SPONSORED_BRANDS", reportTypeId: "sbSearchTerm", groupBy: "searchTerm",
    columns: ["date", "campaignId", "adGroupId", "keywordId", "keywordText", "matchType", "searchTerm", ...metricsOther],
  },
  "sd:targeting_daily": {
    adProduct: "SPONSORED_DISPLAY", reportTypeId: "sdTargeting", groupBy: "targeting",
    columns: ["date", "campaignId", "adGroupId", "targetingId", "targetingExpression", "targetingText", ...metricsOther],
  },
};

function def(product: AdProduct, kind: DailyKind): Def {
  const d = DEF[`${product}:${kind}`];
  if (!d) throw new Error("この種類の日ごとのレポートはありません");
  return d;
}

/** 日ごとの行のレポートを頼む中身 */
export function dailyReportRequest(product: AdProduct, kind: DailyKind, startDate: string, endDate: string) {
  const d = def(product, kind);
  if (!(startDate <= endDate)) throw new Error("期間の始まりが終わりより後です");
  if (daysBetween(startDate, endDate) + 1 > MAX_RANGE_DAYS) throw new Error(`1回に頼めるのは${MAX_RANGE_DAYS}日までです`);
  return {
    name: `${brandAscii()} ${product.toUpperCase()} ${kind} ${startDate}..${endDate}`,
    startDate,
    endDate,
    configuration: { adProduct: d.adProduct, groupBy: [d.groupBy], columns: d.columns, reportTypeId: d.reportTypeId, timeUnit: "DAILY", format: "GZIP_JSON" },
  };
}

function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * 次に頼む期間を決める。
 *   ・きのうまでの14日をまだ頼んでいなければ、それ
 *   ・頼んであれば、いちばん古く頼んだ日の前を、BACKFILL_DAYS 前まで31日ずつさかのぼる
 *   ・もう全部頼んであれば null
 * oldestStart：この種類で頼んだ（できた・待っている）レポートのうち、いちばん古い始まりの日（なければ null）
 */
export function nextDailyRange(
  today: string,
  lookback: { start: string; end: string },
  requestedLatest: boolean,
  oldestStart: string | null,
): { start: string; end: string } | null {
  if (!requestedLatest) return lookback;
  const floor = addDays(today, -BACKFILL_DAYS);
  const oldest = oldestStart ?? lookback.start;
  if (oldest <= floor) return null;
  const end = addDays(oldest, -1);
  const start = [floor, addDays(end, -(MAX_RANGE_DAYS - 1))].sort().at(-1)!;
  return { start, end };
}

export type DailyTargetRow = {
  date: string;
  campaignId: string;
  adGroupId: string | null;
  targetId: string | null;
  targetText: string;
  matchType: string | null;
  searchTerm: string | null;
  impressions: number;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
  units: number;
};
export type DailyProductRow = {
  date: string;
  campaignId: string;
  adGroupId: string | null;
  adId: string | null;
  asin: string | null;
  sellerSku: string | null;
  impressions: number;
  clicks: number;
  cost: number;
  sales: number;
  orders: number;
  units: number;
  sameSkuSales: number;
  sameSkuOrders: number;
};
export type DailyPurchasedRow = {
  date: string;
  campaignId: string;
  adGroupId: string | null;
  targetId: string | null;
  matchType: string | null;
  advertisedAsin: string | null;
  advertisedSku: string | null;
  purchasedAsin: string;
  orders: number;
  units: number;
  sales: number;
};
export type DailyParsed =
  | { kind: "targeting_daily" | "search_terms_daily"; rows: DailyTargetRow[]; skipped: number }
  | { kind: "advertised_product"; rows: DailyProductRow[]; skipped: number }
  | { kind: "purchased_product"; rows: DailyPurchasedRow[]; skipped: number };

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
const asinOf = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  return /^[A-Z0-9]{10}$/.test(s) ? s : null;
};
/** "2026-12-01" か "20261201" を、その期間の中の日付として読む */
export function dateOf(v: unknown, start: string, end: string): string | null {
  const s = typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "";
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(s);
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  if (Number.isNaN(Date.parse(`${d}T00:00:00Z`)) || d < start || d > end) return null;
  return d;
}

/** レポートの行を読む。期間の外の日付・ID のない行・マイナスの数字は飛ばす */
export function parseDailyReport(body: unknown, product: AdProduct, kind: DailyKind, start: string, end: string): DailyParsed {
  def(product, kind);
  const list = Array.isArray(body) ? body : [];
  const sp = product === "sp";
  let skipped = 0;
  if (kind === "advertised_product") {
    const rows: DailyProductRow[] = [];
    for (const r of list) {
      const o = (r ?? {}) as Record<string, unknown>;
      const date = dateOf(o.date, start, end);
      const campaignId = idOf(o.campaignId);
      const asin = asinOf(o.advertisedAsin);
      const sellerSku = text(o.advertisedSku, 200);
      const m = [
        num(o.impressions, false), num(o.clicks, false), num(o.cost, true), num(o.sales14d, true), num(o.purchases14d, false),
        num(o.unitsSoldClicks14d, false), num(o.attributedSalesSameSku14d, true), num(o.purchasesSameSku14d, false),
      ];
      if (!date || !campaignId || (!asin && !sellerSku) || m.some((x) => x === null)) {
        skipped += 1;
        continue;
      }
      const [impressions, clicks, cost, sales, orders, units, sameSkuSales, sameSkuOrders] = m as number[];
      rows.push({ date, campaignId, adGroupId: idOf(o.adGroupId), adId: idOf(o.adId), asin, sellerSku, impressions, clicks, cost, sales, orders, units, sameSkuSales, sameSkuOrders });
    }
    return { kind, rows, skipped };
  }
  if (kind === "purchased_product") {
    const rows: DailyPurchasedRow[] = [];
    for (const r of list) {
      const o = (r ?? {}) as Record<string, unknown>;
      const date = dateOf(o.date, start, end);
      const campaignId = idOf(o.campaignId);
      const purchasedAsin = asinOf(o.purchasedAsin);
      const m = [num(o.purchasesOtherSku14d, false), num(o.unitsSoldOtherSku14d, false), num(o.salesOtherSku14d, true)];
      if (!date || !campaignId || !purchasedAsin || m.some((x) => x === null)) {
        skipped += 1;
        continue;
      }
      const [orders, units, sales] = m as number[];
      rows.push({
        date, campaignId, adGroupId: idOf(o.adGroupId), targetId: idOf(o.keywordId), matchType: text(o.matchType, 60),
        advertisedAsin: asinOf(o.advertisedAsin), advertisedSku: text(o.advertisedSku, 200), purchasedAsin, orders, units, sales,
      });
    }
    return { kind, rows, skipped };
  }
  const rows: DailyTargetRow[] = [];
  for (const r of list) {
    const o = (r ?? {}) as Record<string, unknown>;
    const date = dateOf(o.date, start, end);
    const campaignId = idOf(o.campaignId);
    const targetText = text(o.keyword ?? o.keywordText ?? o.targetingText ?? o.targeting ?? o.targetingExpression, 500);
    const searchTerm = kind === "search_terms_daily" ? text(o.searchTerm, 300) : null;
    const m = [
      num(o.impressions, false), num(o.clicks, false), num(o.cost, true),
      num(sp ? o.sales14d : o.sales, true), num(sp ? o.purchases14d : o.purchases, false), num(sp ? o.unitsSoldClicks14d : o.unitsSold, false),
    ];
    if (!date || !campaignId || !targetText || (kind === "search_terms_daily" && !searchTerm) || m.some((x) => x === null)) {
      skipped += 1;
      continue;
    }
    const [impressions, clicks, cost, sales, orders, units] = m as number[];
    rows.push({
      date, campaignId, adGroupId: idOf(o.adGroupId), targetId: idOf(o.keywordId ?? o.targetingId), targetText,
      matchType: text(o.matchType ?? o.keywordType, 60), searchTerm, impressions, clicks, cost, sales, orders, units,
    });
  }
  return { kind, rows, skipped };
}
