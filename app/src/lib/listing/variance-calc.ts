// 出品台帳の見込みと実績の差（月1回）の計算。DB を使わないので、そのままテストできる（ルール5・10）。
//   ・見込みは「仕入単価の入力」が税込なら税抜に直してから比べる（実績は税抜の本体 ＋ 振り分けた諸費用）
//   ・差 ＝ 実績 − 見込み。見込みは意図して高めに置くので、ふつうはマイナス（見込みより安く仕入れられた）になる
//   ・金額は円の整数。率は見込みに対する割合

/** 見込みの金額を税抜にそろえる */
export function toTaxEx(amount: number, costIn: "ex" | "in", taxRate: number): number {
  return costIn === "in" ? Math.round(amount / (1 + taxRate / 100)) : Math.round(amount);
}

export type VarianceRow = { est: number; actual: number; diff: number; pct: number | null };

export function variance(est: number, actual: number): VarianceRow {
  return { est, actual, diff: actual - est, pct: est > 0 ? (actual - est) / est : null };
}

/** 機種ごとにまとめる（台数・見込みの合計・実績の合計・差） */
export function bySku<T extends { skuId: number; code: string; name: string; est: number; actual: number }>(units: T[]) {
  const m = new Map<number, { skuId: number; code: string; name: string; units: number; est: number; actual: number }>();
  for (const u of units) {
    const r = m.get(u.skuId) ?? { skuId: u.skuId, code: u.code, name: u.name, units: 0, est: 0, actual: 0 };
    r.units += 1;
    r.est += u.est;
    r.actual += u.actual;
    m.set(u.skuId, r);
  }
  return [...m.values()].map((r) => ({ ...r, ...variance(r.est, r.actual) })).sort((a, b) => a.code.localeCompare(b.code));
}

/** 部品ごと：見込み単価（税抜）と、その月の仕入れの平均単価（税抜・諸費用込み） */
export function partVariance(p: { estUnitEx: number | null; count: number; totalActual: number }): { avgActual: number | null; diff: number | null; pct: number | null } {
  if (p.count === 0) return { avgActual: null, diff: null, pct: null };
  const avg = Math.round(p.totalActual / p.count);
  if (p.estUnitEx === null) return { avgActual: avg, diff: null, pct: null };
  return { avgActual: avg, diff: avg - p.estUnitEx, pct: p.estUnitEx > 0 ? (avg - p.estUnitEx) / p.estUnitEx : null };
}

/** 前の月（日本時間の 'YYYY-MM'） */
export function previousMonth(now: Date): string {
  const jst = new Date(now.getTime() + 9 * 3600_000);
  const y = jst.getUTCFullYear();
  const m = jst.getUTCMonth(); // 0 始まり ＝ 前の月の番号
  return m === 0 ? `${y - 1}-12` : `${y}-${String(m).padStart(2, "0")}`;
}
