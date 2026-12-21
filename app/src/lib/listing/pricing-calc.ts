// 出品台帳の見込み原価と売価の計算（台帳と同じ式）。DB を使わないので、そのままテストできる（ルール5・10）。
//   ・見込み原価＝出品用の部品の見込みの仕入単価 × 数 ＋ ルールの加算 ＋ シリーズの加算 ＋ この構成だけの調整
//   ・課税事業者（ex）：売上も費用も税抜で数える。売価に含まれる消費税は預かり分として売上から除く
//     免税事業者（in）：税込のまま数える
//   ・仕入単価・円の共通コストを「税込で入れた」設定なら、税抜に直してから数える（costFactor）
//   ・売価は税込の円の整数。画面に出す利益などの金額は円に四捨五入する（率は丸める前の値から）

export type PricingSettings = {
  taxMode: "ex" | "in";
  costIn: "ex" | "in";
  taxRate: number;
  feeRate: number;
  feeTax: boolean;
  targetMargin: number;
  minMargin: number;
  roundUnit: number;
  roundEnding: number;
  jumpPct: number;
  costLines: { name: string; type: "fixed" | "pct"; value: number; notax: boolean }[];
};

/** 入れた金額（仕入単価・円の共通コスト）を、計算で使う側（ex＝税抜、in＝税込）に直す係数 */
export function costFactor(st: PricingSettings): number {
  const t = st.taxRate / 100;
  if (st.costIn === st.taxMode) return 1;
  return st.taxMode === "ex" ? 1 / (1 + t) : 1 + t;
}

function coeffs(st: PricingSettings) {
  const t = st.taxRate / 100;
  const f = st.feeRate / 100;
  const cf = costFactor(st);
  let fixed = 0;
  let pct = 0;
  for (const l of st.costLines) {
    if (l.type === "pct") pct += l.value / 100;
    else fixed += l.notax ? l.value : l.value * cf;
  }
  if (st.taxMode === "in") return { cf, fixed, pct, rev: 1, fee: f * (st.feeTax ? 1 + t : 1) };
  return { cf, fixed, pct, rev: 1 / (1 + t), fee: f };
}

export type PriceEval = {
  /** 見込み原価（部品。計算で使う側に直したもの） */
  base: number;
  /** 部品＋1台あたりの共通コスト */
  cost: number;
  /** 損益分岐の売価（税込・円。切り上げ） */
  breakEven: number | null;
  price: number | null;
  /** 売上（ex は税抜）・手数料・売価に対する%のコスト・利益（円） */
  revenue: number | null;
  fee: number | null;
  pctCost: number | null;
  profit: number | null;
  /** 利益率（売上に対する。0.1 ＝ 10%） */
  margin: number | null;
};

/** baseCost ＝ 部品の見込み原価の合計（入れたままの金額）、price ＝ 税込の売価 */
export function evalPrice(st: PricingSettings, baseCost: number, price: number | null): PriceEval {
  const k = coeffs(st);
  const base = baseCost * k.cf;
  const cost = base + k.fixed;
  const kk = k.rev - k.fee - k.pct;
  const breakEven = kk > 0 ? Math.ceil(cost / kk) : null;
  const r = { base: Math.round(base), cost: Math.round(cost), breakEven, price };
  if (price === null) return { ...r, revenue: null, fee: null, pctCost: null, profit: null, margin: null };
  const revenue = price * k.rev;
  const fee = price * k.fee;
  const pctCost = price * k.pct;
  const profit = revenue - fee - pctCost - cost;
  return { ...r, revenue: Math.round(revenue), fee: Math.round(fee), pctCost: Math.round(pctCost), profit: Math.round(profit), margin: revenue > 0 ? profit / revenue : null };
}

/** 売価の端数をそろえる（例：1,000円単位で末尾 800 → 219,800）。raw 以上でいちばん小さい値 */
export function roundPrice(raw: number, unit: number, ending: number): number {
  const u = Math.max(1, Math.round(unit));
  const end = ((Math.round(ending) % u) + u) % u;
  let p = Math.ceil((raw - end) / u) * u + end;
  if (p < raw) p += u;
  return Math.round(p);
}

/** 目標の利益率（%。省けば設定の値）になる、いちばん安い売価 */
export function suggestPrice(st: PricingSettings, baseCost: number, marginPct?: number): number | null {
  const k = coeffs(st);
  const m = (marginPct ?? st.targetMargin) / 100;
  const kk = k.rev * (1 - m) - k.fee - k.pct;
  if (kk <= 0) return null;
  return roundPrice((baseCost * k.cf + k.fixed) / kk, st.roundUnit, st.roundEnding);
}

export type CostLine = { label: string; name: string; qty: number; unit: number | null; amount: number };

/** 見込み原価の内訳。単価のない部品は missing に入れ、0円として足す（売価は出せないので警告にする） */
export function childCost(
  slots: { label: string; name: string; qty: number; estCost: number | null }[],
  extras: { label: string; amount: number }[],
): { base: number; lines: CostLine[]; missing: string[] } {
  const lines: CostLine[] = [];
  const missing: string[] = [];
  for (const s of slots) {
    if (s.estCost === null) missing.push(s.name);
    lines.push({ label: s.label, name: s.name, qty: s.qty, unit: s.estCost, amount: (s.estCost ?? 0) * s.qty });
  }
  for (const e of extras) if (e.amount) lines.push({ label: e.label, name: "", qty: 1, unit: e.amount, amount: e.amount });
  return { base: lines.reduce((t, l) => t + l.amount, 0), lines, missing: [...new Set(missing)] };
}

export type PriceIssue = { level: "error" | "warn"; code: "cost" | "noprice" | "loss" | "lowmargin" | "jump" | "invert"; message: string };

const yen = (n: number) => `${n < 0 ? "−" : ""}${Math.abs(Math.round(n)).toLocaleString("ja-JP")}円`;

/**
 * 1台ごとの注意。error は書き出しを止める（赤字と急な値動きは、その売価を確認すれば止めない）。
 * prev ＝ 前回書き出した売価（なければ取り込んだときの Amazon の価格）
 */
export function priceIssues(
  st: PricingSettings,
  c: { missing: string[]; price: number | null; ev: PriceEval; prev: number | null; ackLoss: number | null; ackJump: number | null },
): PriceIssue[] {
  const out: PriceIssue[] = [];
  if (c.missing.length > 0) out.push({ level: "error", code: "cost", message: `見込みの仕入単価がない：${c.missing.join("、")}` });
  if (c.price === null) {
    out.push({ level: "error", code: "noprice", message: "売価が未設定" });
    return out;
  }
  if (c.missing.length === 0 && c.ev.profit !== null) {
    if (c.ev.profit < 0) {
      if (c.ackLoss !== c.price) out.push({ level: "error", code: "loss", message: `赤字：利益 ${yen(c.ev.profit)}（損益分岐 ${c.ev.breakEven === null ? "—" : yen(c.ev.breakEven)}）` });
    } else if (c.ev.margin !== null && c.ev.margin * 100 < st.minMargin) {
      out.push({ level: "warn", code: "lowmargin", message: `利益率 ${(c.ev.margin * 100).toFixed(1)}% が下限 ${st.minMargin}% 未満` });
    }
  }
  if (c.prev !== null && c.prev > 0) {
    const d = ((c.price - c.prev) / c.prev) * 100;
    if (Math.abs(d) > st.jumpPct && c.ackJump !== c.price) out.push({ level: "error", code: "jump", message: `前回 ${yen(c.prev)} から ${d > 0 ? "+" : ""}${d.toFixed(0)}% 変わっている` });
  }
  return out;
}

/**
 * 上位の構成なのに安いもの：1つの項目だけちがう構成どうしで、見込み原価が高いのに売価が安い。
 * rows の sel は項目ごとの部品（項目 id → 部品 id）。戻り値は行ごとの注意
 */
export function invertIssues(
  axes: { id: number; name: string }[],
  rows: { key: string; sel: Record<number, number>; base: number; price: number | null; sku: string }[],
): Map<string, PriceIssue[]> {
  const out = new Map<string, PriceIssue[]>();
  const priced = rows.filter((r) => r.price !== null && axes.every((a) => r.sel[a.id] !== undefined));
  for (const axis of axes) {
    const groups = new Map<string, typeof priced>();
    for (const r of priced) {
      const k = axes.filter((a) => a.id !== axis.id).map((a) => r.sel[a.id]).join("|");
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      for (const x of g) {
        const y = g.find((o) => o !== x && x.base > o.base && x.price! < o.price!);
        if (y) out.set(x.key, [...(out.get(x.key) ?? []), { level: "warn", code: "invert", message: `${axis.name}が上位（原価 +${yen(x.base - y.base)}）なのに ${y.sku} より安い` }]);
      }
    }
  }
  return out;
}

/** 画面から送られた売価の設定を確かめる。だめなら理由を返す */
export function parseSettingsInput(raw: unknown): { ok: true; value: PricingSettings } | { ok: false; message: string } {
  if (typeof raw !== "object" || raw === null) return { ok: false, message: "設定が読めません。" };
  const o = raw as Record<string, unknown>;
  const num = (k: string, lo: number, hi: number, label: string): number | string => {
    const n = Number(o[k]);
    return Number.isFinite(n) && n >= lo && n <= hi ? Math.round(n * 100) / 100 : `${label}は ${lo}〜${hi} で入れてください。`;
  };
  const vals = {
    taxRate: num("taxRate", 0, 30, "消費税率"),
    feeRate: num("feeRate", 0, 50, "販売手数料"),
    targetMargin: num("targetMargin", -50, 90, "目標の利益率"),
    minMargin: num("minMargin", -50, 90, "利益率の下限"),
    jumpPct: num("jumpPct", 0, 1000, "値動きで止める幅"),
  };
  for (const v of Object.values(vals)) if (typeof v === "string") return { ok: false, message: v };
  const unit = Number(o.roundUnit);
  const ending = Number(o.roundEnding);
  if (!Number.isInteger(unit) || unit < 1 || unit > 100000) return { ok: false, message: "端数の単位が正しくありません。" };
  if (!Number.isInteger(ending) || ending < 0 || (unit > 1 && ending >= unit)) return { ok: false, message: "末尾は単位より小さい数にしてください。" };
  const lines = Array.isArray(o.costLines) ? o.costLines : [];
  if (lines.length > 30) return { ok: false, message: "共通のコストは30行までです。" };
  const costLines: PricingSettings["costLines"] = [];
  for (const l of lines) {
    const x = (l ?? {}) as Record<string, unknown>;
    const name = String(x.name ?? "").trim().slice(0, 60);
    const type = x.type === "pct" ? "pct" : "fixed";
    const value = Number(x.value);
    if (!name && !value) continue;
    if (!name) return { ok: false, message: "共通のコストの名目を入れてください。" };
    if (type === "fixed" && (!Number.isSafeInteger(value) || value < 0 || value > 10_000_000)) return { ok: false, message: `「${name}」は0円以上の整数で入れてください。` };
    if (type === "pct" && (!Number.isFinite(value) || value < 0 || value > 100)) return { ok: false, message: `「${name}」は0〜100%で入れてください。` };
    costLines.push({ name, type, value: type === "pct" ? Math.round(value * 100) / 100 : value, notax: x.notax === true });
  }
  return {
    ok: true,
    value: {
      taxMode: o.taxMode === "in" ? "in" : "ex",
      costIn: o.costIn === "in" ? "in" : "ex",
      taxRate: vals.taxRate as number,
      feeRate: vals.feeRate as number,
      feeTax: o.feeTax !== false,
      targetMargin: vals.targetMargin as number,
      minMargin: vals.minMargin as number,
      roundUnit: unit,
      roundEnding: unit === 1 ? 0 : ending,
      jumpPct: vals.jumpPct as number,
      costLines,
    },
  };
}

/** 利益率から売価を決めるときの選び先（％。前の出品台帳と同じ5%刻み） */
export const MARGIN_STEPS = [5, 10, 15, 20, 25, 30] as const;
export type MarginOption = { pct: number; price: number | null; profit: number | null };

/** 原価から、利益率ごとの売価（端数ルールで切り上げ）とそのときの利益 */
export function marginOptions(st: PricingSettings, baseCost: number): MarginOption[] {
  return MARGIN_STEPS.map((pct) => {
    const price = suggestPrice(st, baseCost, pct);
    return { pct, price, profit: price === null ? null : evalPrice(st, baseCost, price).profit };
  });
}
