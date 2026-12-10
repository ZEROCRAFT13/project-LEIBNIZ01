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
  rows: {
    /** pc … PC、parts … 部品の出品、null（または無し）… 機種に登録していない出品 */
    kind?: "pc" | "parts" | null;
    sums: SumsInput;
    row: { units: number; revenue: number; fees: number; cost: number | null; gross: number | null };
  }[];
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
  /** PC・部品の出品・機種に登録していない出品ごとの数字（PC の平均単価に部品が混ざらないように） */
  byKind: Record<KindKey, KindSummary>;
  hasData: boolean;
};

export type KindKey = "pc" | "parts" | "unregistered";

export type KindSummary = {
  /** 台数（部品の出品は出品の個数。セットは1個） */
  units: number;
  /** 売上（税抜。割引・返金を引いた額） */
  revenue: number;
  /** 1台（1個）あたりの売上（円、四捨五入）。売れていなければ null */
  avgPrice: number | null;
  /** 粗利（広告費の前）。原価を出せた機種・出品だけ */
  gross: number;
  /** 粗利率（原価を出せた機種・出品の売上に対する %） */
  marginPct: number | null;
  /** 原価を出せない機種・出品の台数と売上（粗利に入っていない） */
  missingUnits: number;
  missingRevenue: number;
};

/** 機種の種類ごとの数字（広告費は機種に割り振らないので、ここには入れない） */
export function kindSummary(rows: MonthInput["rows"]): KindSummary {
  let units = 0;
  let revenue = 0;
  let gross = 0;
  let missingUnits = 0;
  let missingRevenue = 0;
  for (const { sums, row } of rows) {
    units += row.units;
    revenue += row.revenue;
    if (row.cost === null || row.gross === null) {
      missingUnits += row.units;
      missingRevenue += row.revenue;
      continue;
    }
    gross += row.revenue + (row.fees - sums.ads) - row.cost;
  }
  return {
    units,
    revenue,
    avgPrice: units > 0 ? Math.round(revenue / units) : null,
    gross,
    marginPct: pct(gross, revenue - missingRevenue),
    missingUnits,
    missingRevenue,
  };
}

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
    byKind: {
      pc: kindSummary(m.rows.filter((r) => r.kind === "pc")),
      parts: kindSummary(m.rows.filter((r) => r.kind === "parts")),
      unregistered: kindSummary(m.rows.filter((r) => !r.kind)),
    },
    hasData: m.rows.length > 0 || Object.values(u).some((v) => v !== 0),
  };
}

/** 前の月からの増減（%、小数1桁）。前の月が0以下なら出さない */
export function changePct(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) * 1000) / previous) / 10;
}

// ---------- 事業全体（管理会計） ----------
//   経費（口座の出金に区分を付けたもの ＋ 手入力）を区分ごとに足し、貢献利益から引く。
//   経費は払った額（税込）で記録しているので、区分が「消費税を含む」なら1件ずつ税抜にしてから足す（10/11、円未満は四捨五入）。

export type ExpenseItem = { month: string; categoryId: number; category: string; sortOrder: number; taxable: boolean; amount: number };

export type CategoryExpense = { categoryId: number; category: string; amount: number; paid: number };

/** 部品の販売（取引先へ）。月ごと。売上 = 部品の値段の合計（税抜）＋ 振込手数料、原価 = 部品の原価 */
export type PartSaleMonth = { month: string; revenue: number; cost: number };

export type BusinessMonth = {
  month: string;
  /** 部品の販売の売上・原価・差（その月の確定した販売） */
  partSales: { revenue: number; cost: number; profit: number };
  /** 区分ごとの経費（税抜）と払った額（税込）。並びは区分の順 */
  expenses: CategoryExpense[];
  expenseTotal: number;
  /** 事業全体の利益 = 貢献利益 ＋ 部品の販売の差 − 経費 */
  businessProfit: number;
};

/** 経費1件の税抜の額 */
export function expenseExclTax(amount: number, taxable: boolean): number {
  return taxable ? Math.round((amount * 10) / 11) : amount;
}

export function businessMonth(
  summary: Pick<MonthSummary, "month" | "contribution">,
  items: ExpenseItem[],
  partSales: PartSaleMonth[] = [],
): BusinessMonth {
  const by = new Map<number, CategoryExpense & { sortOrder: number }>();
  for (const it of items) {
    if (it.month !== summary.month) continue;
    const row = by.get(it.categoryId) ?? { categoryId: it.categoryId, category: it.category, amount: 0, paid: 0, sortOrder: it.sortOrder };
    row.amount += expenseExclTax(it.amount, it.taxable);
    row.paid += it.amount;
    by.set(it.categoryId, row);
  }
  const expenses = [...by.values()]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.categoryId - b.categoryId)
    .map(({ categoryId, category, amount, paid }) => ({ categoryId, category, amount, paid }));
  const expenseTotal = expenses.reduce((a, e) => a + e.amount, 0);
  const ps = partSales.filter((p) => p.month === summary.month);
  const revenue = ps.reduce((a, p) => a + p.revenue, 0);
  const cost = ps.reduce((a, p) => a + p.cost, 0);
  const profit = revenue - cost;
  return {
    month: summary.month,
    partSales: { revenue, cost, profit },
    expenses,
    expenseTotal,
    businessProfit: summary.contribution + profit - expenseTotal,
  };
}
