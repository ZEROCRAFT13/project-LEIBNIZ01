// ビジネスレポート（売上・トラフィック。GET_SALES_AND_TRAFFIC_REPORT）を読む決め方（広告運用 追加設計書 9章・10章）。DB・通信を使わない。
//   ・子 ASIN ごと。1日ずつ頼む（ASIN ごとの数字は頼んだ期間の合計なので、日ごとにするため）
//   ・Brand Analytics のロールが要る。購入者の情報は入らない
export type TrafficRow = { asin: string; parentAsin: string | null; sessions: number; pageViews: number; units: number; sales: number };

const asinOf = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim().toUpperCase() : "";
  return /^[A-Z0-9]{10}$/.test(s) ? s : null;
};
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : v == null ? 0 : null);

/** 1日ぶんを頼む中身（日本時間のその日） */
export function trafficReportOptions(day: string) {
  return {
    dataStartTime: `${day}T00:00:00+09:00`,
    dataEndTime: `${day}T23:59:59+09:00`,
    reportOptions: { dateGranularity: "DAY", asinGranularity: "CHILD" },
  };
}

export function parseTrafficReport(text: string): { rows: TrafficRow[]; skipped: number } {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { rows: [], skipped: 0 };
  }
  const list = (body as { salesAndTrafficByAsin?: unknown })?.salesAndTrafficByAsin;
  const rows: TrafficRow[] = [];
  let skipped = 0;
  for (const r of Array.isArray(list) ? list : []) {
    const o = (r ?? {}) as Record<string, unknown>;
    const t = (o.trafficByAsin ?? {}) as Record<string, unknown>;
    const s = (o.salesByAsin ?? {}) as Record<string, unknown>;
    const asin = asinOf(o.childAsin) ?? asinOf(o.asin);
    const sessions = n(t.sessions) ?? null;
    const browser = n(t.browserSessions);
    const app = n(t.mobileAppSessions);
    const sess = t.sessions != null ? sessions : browser !== null && app !== null ? browser + app : null;
    const pageViews = t.pageViews != null ? n(t.pageViews) : (n(t.browserPageViews) ?? 0) + (n(t.mobileAppPageViews) ?? 0);
    const units = n(s.unitsOrdered);
    const amount = n((s.orderedProductSales as { amount?: unknown } | undefined)?.amount);
    if (!asin || sess === null || pageViews === null || units === null || amount === null) {
      skipped += 1;
      continue;
    }
    rows.push({ asin, parentAsin: asinOf(o.parentAsin), sessions: Math.trunc(sess), pageViews: Math.trunc(pageViews), units: Math.trunc(units), sales: Math.round(amount) });
  }
  return { rows, skipped };
}

/** 次に頼む日：きのうがまだならきのう。あれば、まだ頼んでいない日を新しい順に（60日前まで）。なければ null */
export function nextTrafficDay(today: string, asked: Set<string>, backDays = 60): string | null {
  for (let i = 1; i <= backDays; i++) {
    const d = new Date(Date.parse(`${today}T00:00:00Z`) - i * 86_400_000).toISOString().slice(0, 10);
    if (!asked.has(d)) return d;
  }
  return null;
}
