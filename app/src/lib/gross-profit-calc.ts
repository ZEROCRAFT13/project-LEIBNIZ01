// 機種ごとの粗利の計算（DB を使わない。ルール5：金額は円の整数、プログラムで足す）。
//   原価は次の順で決める
//     actual      … 注文と個体がひもづき、組み込んだ部品の記録が揃った個体の、部品の仕入れ値（税抜）の合計
//     purchase    … 構成表の枠ごとに、使ってよい型番の直近90日の仕入れ単価（税抜）の平均 × 枠の数
//     provisional … 仕入れの記録がない枠は、型番の「仮の単価」の平均 × 枠の数
//     missing     … どれもない枠がある（原価を出さない）
//   粗利 = 売上（税抜）＋ 割引 ＋ 返金 ＋ Amazon 手数料 ＋ FBA 手数料 ＋ その他 − 原価（手数料などはマイナスの数）
//   消費税は含めない。広告費は機種に割り振らない（月全体で引く）

export type CostSource = "actual" | "purchase" | "provisional" | "missing";

/** 悪いほうを返す（実際 < 平均 < 仮 < なし） */
export function worseSource(a: CostSource, b: CostSource): CostSource {
  const order: CostSource[] = ["actual", "purchase", "provisional", "missing"];
  return order[Math.max(order.indexOf(a), order.indexOf(b))];
}

export const COST_SOURCE_LABELS: Record<CostSource, string> = {
  actual: "実際",
  purchase: "仕入れの平均",
  provisional: "仮の単価",
  missing: "単価なし",
};

export type SlotCostInput = {
  slot: string;
  /** この枠に付ける数（メモリ2枚など） */
  qty: number;
  /** 使ってよい型番の、期間内の仕入れの個数と金額（税抜）の合計 */
  purchasedQty: number;
  purchasedAmount: number;
  /** 使ってよい型番の仮の単価（入っているものだけ） */
  provisionals: number[];
};

export type SlotCost = { slot: string; cost: number | null; source: Exclude<CostSource, "actual"> };

export function slotCost(s: SlotCostInput): SlotCost {
  if (s.purchasedQty > 0) return { slot: s.slot, cost: Math.round((s.qty * s.purchasedAmount) / s.purchasedQty), source: "purchase" };
  if (s.provisionals.length > 0) {
    const sum = s.provisionals.reduce((a, b) => a + b, 0);
    return { slot: s.slot, cost: Math.round((s.qty * sum) / s.provisionals.length), source: "provisional" };
  }
  return { slot: s.slot, cost: null, source: "missing" };
}

export type StandardCost = { cost: number | null; source: Exclude<CostSource, "actual">; slots: SlotCost[]; missing: string[] };

/** 構成表から1台の原価を見積もる。枠がない・単価のない枠があるときは cost = null */
export function standardCost(slots: SlotCostInput[]): StandardCost {
  const each = slots.map(slotCost);
  const missing = each.filter((s) => s.source === "missing").map((s) => s.slot);
  if (each.length === 0) return { cost: null, source: "missing", slots: [], missing: [] };
  const source = each.reduce<CostSource>((a, s) => worseSource(a, s.source), "purchase") as StandardCost["source"];
  const cost = missing.length > 0 ? null : each.reduce((a, s) => a + (s.cost as number), 0);
  return { cost, source, slots: each, missing };
}

export type ProfitInput = {
  units: number;
  sales: number;
  promotion: number;
  refund: number;
  amazonFees: number;
  fbaFees: number;
  other: number;
  /** 記録が揃った個体の原価（units を超えた分は使わない） */
  actualCosts: number[];
  standard: { cost: number | null; source: Exclude<CostSource, "actual"> };
};

export type ProfitRow = {
  units: number;
  revenue: number;
  fees: number;
  cost: number | null;
  costSource: CostSource;
  actualUnits: number;
  gross: number | null;
  perUnit: number | null;
  /** 粗利率（売上に対する %、小数1桁）。売上がなければ null */
  marginPct: number | null;
};

export function profitRow(p: ProfitInput): ProfitRow {
  const units = Math.max(0, p.units);
  const actual = p.actualCosts.slice(0, units);
  const rest = units - actual.length;
  const revenue = p.sales + p.promotion + p.refund;
  const fees = p.amazonFees + p.fbaFees + p.other;
  let cost: number | null = actual.reduce((a, b) => a + b, 0);
  let costSource: CostSource = "actual";
  if (rest > 0) {
    costSource = actual.length > 0 ? worseSource("purchase", p.standard.source) : p.standard.source;
    cost = p.standard.cost === null ? null : cost + rest * p.standard.cost;
  }
  const gross = cost === null ? null : revenue + fees - cost;
  return {
    units,
    revenue,
    fees,
    cost,
    costSource,
    actualUnits: actual.length,
    gross,
    perUnit: gross === null || units === 0 ? null : Math.round(gross / units),
    marginPct: gross === null || p.sales <= 0 ? null : Math.round((gross * 1000) / p.sales) / 10,
  };
}

/** 'YYYY-MM' を確かめて、その月の始まりと次の月の始まり（日本時間）を返す。形がちがえば null */
export function monthRange(month: string): { start: Date; end: Date } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12 || y < 2020 || y > 2100) return null;
  const start = new Date(Date.UTC(y, mo - 1, 1) - 9 * 3600_000);
  const end = new Date(Date.UTC(mo === 12 ? y + 1 : y, mo === 12 ? 0 : mo, 1) - 9 * 3600_000);
  return { start, end };
}

/** 日本時間の 'YYYY-MM' を、新しい順に n か月分（今月を含む） */
export function recentMonths(now: Date, n: number): string[] {
  const jst = new Date(now.getTime() + 9 * 3600_000);
  let y = jst.getUTCFullYear();
  let m = jst.getUTCMonth() + 1;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m -= 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
  }
  return out;
}
