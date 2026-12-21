// シリーズ（親 ASIN）ごとの広告の集計と TACoS（広告運用 追加設計書 5章。仕様書 F14）。DB を使わない。
//   ・お客様は広告で1つの機種のページに入り、同じページで別の構成に切り替えて買うので、良し悪しは機種ではなくシリーズで見る
//   ・広告費・クリック・広告経由の売上は「広告した商品ごと」の実績（SP）を、出品 → シリーズでまとめる
//   ・広告経由の売上は、広告した機種そのものの分と、ほかの機種の分（購入商品レポート）に分け、ほかの機種はシリーズの中と外に分ける
//   ・TACoS ＝ シリーズの広告費 ÷ シリーズの全体の売上（広告を通らない売上も含む。税込）
//   ・シリーズは出品台帳（F15）のシリーズ。台帳にない出品は、機種ごとに1つのまとまりとして出す

export type SeriesRef = { key: string; name: string; inLedger: boolean };
export type AdProductRow = { sellerSku: string | null; asin: string | null; impressions: number; clicks: number; cost: number; sales: number; orders: number; sameSkuSales: number };
export type PurchasedRow = { advertisedSku: string | null; advertisedAsin: string | null; purchasedAsin: string; sales: number; orders: number };
export type TotalRow = { sellerSku: string; sales: number };

export type SeriesSummary = {
  key: string;
  name: string;
  inLedger: boolean;
  impressions: number;
  clicks: number;
  cost: number;
  /** 広告経由の売上（クリックから14日） */
  adSales: number;
  adOrders: number;
  /** うち、広告した機種そのもの */
  sameSkuSales: number;
  /** うち、ほかの機種（シリーズの中） */
  otherInSeries: number;
  /** うち、ほかの機種（シリーズの外） */
  otherOutside: number;
  /** 全体の売上（広告を通らない分も含む） */
  totalSales: number;
  /** 広告費 ÷ 全体の売上（%・小数1桁）。売上がなければ null */
  tacosPct: number | null;
  /** 広告費 ÷ 広告経由の売上（%・小数1桁） */
  acosPct: number | null;
};

const pct = (a: number, b: number): number | null => (b > 0 ? Math.round((a * 1000) / b) / 10 : null);

/**
 * まとめる。bySku：セラー SKU → シリーズ、byAsin：ASIN → シリーズ（購入商品の行き先と、SKU のない行のため）
 */
export function summarizeSeries(
  bySku: Map<string, SeriesRef>,
  byAsin: Map<string, SeriesRef>,
  ads: AdProductRow[],
  purchased: PurchasedRow[],
  totals: TotalRow[],
): { rows: SeriesSummary[]; unknownCost: number } {
  const acc = new Map<string, SeriesSummary>();
  const get = (ref: SeriesRef): SeriesSummary => {
    let s = acc.get(ref.key);
    if (!s) {
      s = { key: ref.key, name: ref.name, inLedger: ref.inLedger, impressions: 0, clicks: 0, cost: 0, adSales: 0, adOrders: 0, sameSkuSales: 0, otherInSeries: 0, otherOutside: 0, totalSales: 0, tacosPct: null, acosPct: null };
      acc.set(ref.key, s);
    }
    return s;
  };
  const refOf = (sku: string | null, asin: string | null) => (sku ? bySku.get(sku) : undefined) ?? (asin ? byAsin.get(asin) : undefined) ?? null;
  let unknownCost = 0;
  for (const r of ads) {
    const ref = refOf(r.sellerSku, r.asin);
    if (!ref) {
      unknownCost += r.cost;
      continue;
    }
    const s = get(ref);
    s.impressions += r.impressions;
    s.clicks += r.clicks;
    s.cost += r.cost;
    s.adSales += r.sales;
    s.adOrders += r.orders;
    s.sameSkuSales += r.sameSkuSales;
  }
  for (const p of purchased) {
    const from = refOf(p.advertisedSku, p.advertisedAsin);
    if (!from) continue;
    const to = byAsin.get(p.purchasedAsin);
    const s = get(from);
    if (to && to.key === from.key) s.otherInSeries += p.sales;
    else s.otherOutside += p.sales;
  }
  for (const t of totals) {
    const ref = bySku.get(t.sellerSku);
    if (ref) get(ref).totalSales += t.sales;
  }
  const rows = [...acc.values()].map((s) => ({ ...s, tacosPct: pct(s.cost, s.totalSales), acosPct: pct(s.cost, s.adSales) }));
  rows.sort((a, b) => b.cost - a.cost || b.totalSales - a.totalSales || a.name.localeCompare(b.name, "ja"));
  return { rows, unknownCost };
}

/**
 * SB・SD の実績をシリーズに振り分けるための行（追加設計書 5章）：キャンペーンの日ごとの実績を、広告している ASIN で等分する。
 * 円・回は整数（割り切れない分は先頭の ASIN へ）。広告経由の売上はその ASIN の売上として数える
 */
export function splitCampaignRows(camps: { impressions: number; clicks: number; cost: number; sales: number; orders: number; asins: string[] }[]): AdProductRow[] {
  const out: AdProductRow[] = [];
  const share = (v: number, n: number, i: number) => Math.floor(v / n) + (i === 0 ? v - Math.floor(v / n) * n : 0);
  for (const c of camps) {
    const asins = [...new Set(c.asins)].sort();
    const n = asins.length;
    if (n === 0) continue;
    asins.forEach((asin, i) => {
      const sales = share(c.sales, n, i);
      out.push({ sellerSku: null, asin, impressions: share(c.impressions, n, i), clicks: share(c.clicks, n, i), cost: share(c.cost, n, i), sales, orders: share(c.orders, n, i), sameSkuSales: sales });
    });
  }
  return out;
}
