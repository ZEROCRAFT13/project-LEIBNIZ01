// 売上サマリー（Amazon）の計算（DB を使わない。ルール5：金額は円の整数、プログラムで足す）。
//   月ごとの機種別の粗利（gross-profit.ts）から、月全体の数字を出す。
//   売上（税抜。割引・返金を引いた額）
//   − 手数料（Amazon・FBA。広告費を除く）− 部品の原価 ＝ 粗利（広告費の前）
//   − 広告費 − その他の Amazon の費用（機種にひもづかない在庫保管手数料・月額登録料など）＝ 貢献利益
//   原価を出せない機種（単価のない部品がある）は、粗利から外し、その売上を別に出す（合計が合うように）。
//   手数料などはマイナスの数で入ってくる。画面では費用を正の数で出す。

export type SumsInput = {
  sales: number;
  promotion: number;
  refund: number;
  amazonFees: number;
  fbaFees: number;
  ads: number;
  other: number;
};

export type MonthInput = {
  month: string;
  rows: { sums: SumsInput; row: { units: number; revenue: number; fees: number; cost: number | null; gross: number | null } }[];
  /** セラー SKU のない取引（広告費・在庫保管手数料など） */
  unallocated: SumsInput;
};

export type MonthSummary = {
  month: string;
  /** 売上のある取引の台数 */
  units: number;
  /** 売上（税抜。割引・返金を引いた額） */
  revenue: number;
  /** 原価を出せない機種の売上と台数（粗利に入っていない） */
  missingRevenue: number;
  missingUnits: number;
  /** 手数料（Amazon・FBA など。広告費を除く。正の数） */
  fees: number;
  /** 部品の原価（正の数） */
  cost: number;
  /** 粗利（広告費の前） */
  gross: number;
  /** 広告費（正の数） */
  ads: number;
  /** その他の Amazon の費用（機種にひもづかないもの。正の数） */
  otherCosts: number;
  /** 貢献利益 = 粗利 − 広告費 − その他の Amazon の費用 */
  contribution: number;
  /** 粗利率（原価を出せた機種の売上に対する %、小数1桁） */
  marginPct: number | null;
  /** 広告費 ÷ 売上（%、小数1桁。TACoS） */
  tacosPct: number | null;
  hasData: boolean;
};

/** 費用（マイナスの数）を正の数にする（-0 にしない） */
const cost0 = (n: number): number => 0 - n;
const pct = (num: number, den: number): number | null => (den > 0 ? Math.round((num * 1000) / den) / 10 : null);

export function summarizeMonth(m: MonthInput): MonthSummary {
  const u = m.unallocated;
  const uRevenue = u.sales + u.promotion + u.refund;
  let units = 0;
  let revenue = uRevenue;
  let missingRevenue = 0;
  let missingUnits = 0;
  let fees = 0;
  let cost = 0;
  let gross = uRevenue;
  let ads = cost0(u.ads);
  for (const { sums, row } of m.rows) {
    units += row.units;
    revenue += row.revenue;
    ads += cost0(sums.ads); // 出品にひもづいた広告費（原価のない機種の分も入れる）
    if (row.cost === null || row.gross === null) {
      missingRevenue += row.revenue;
      missingUnits += row.units;
      continue;
    }
    // row.fees は広告費を含むので、広告費を戻して手数料だけにする
    const feesExAds = row.fees - sums.ads;
    fees += cost0(feesExAds);
    cost += row.cost;
    gross += row.revenue + feesExAds - row.cost;
  }
  const otherCosts = cost0(u.amazonFees + u.fbaFees + u.other);
  const contribution = gross - ads - otherCosts;
  return {
    month: m.month,
    units,
    revenue,
    missingRevenue,
    missingUnits,
    fees,
    cost,
    gross,
    ads,
    otherCosts,
    contribution,
    marginPct: pct(gross, revenue - missingRevenue),
    tacosPct: pct(ads, revenue),
    hasData: m.rows.length > 0 || Object.values(u).some((v) => v !== 0),
  };
}

/** 前の月からの増減（%、小数1桁）。前の月が0以下なら出さない */
export function changePct(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) * 1000) / previous) / 10;
}
