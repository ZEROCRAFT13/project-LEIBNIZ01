// 広告の変更案の決まり（仕様書 F14）。DB を使わないので、そのままテストできる。数字はすべてここで計算し、AI に計算させない。
//   ・目標の ACOS ＝ 損益分岐の ACOS × 割合（設定。最初は 80%）
//   ・予算を上げる案：直近7日のうち3日以上、予算の9割以上を使い切っていて（予算切れで止まっている）、
//     14日の ACOS が目標以下、注文が2件以上 → 予算を2割上げる（100円単位で切り上げ）
//   ・予算を下げる案：14日の広告費が3,000円以上で、ACOS が損益分岐を超えている（売れていないも含む）→ 2割下げる（100円単位で切り捨て、最低100円）
//   ・停止の案：配信中で、広告している機種の売れる在庫がすべて0台
//   ・再開の案：このシステムが在庫切れで止めたキャンペーンで、在庫が戻った（人が止めたものは再開しない）
import type { AdProduct } from "@/lib/amazon-ads/calc";

export const DEFAULT_TARGET_RATIO_PCT = 80;
export const BUDGET = {
  cappedShare: 0.9,
  cappedDaysMin: 3,
  ordersMin: 2,
  raise: 1.2,
  lower: 0.8,
  lowerCostMin: 3000,
  min: 100,
  step: 100,
} as const;

/** 目標の ACOS（%・小数1桁）。損益分岐が分からなければ null */
export function targetAcosPct(breakevenPct: number | null, ratioPct: number): number | null {
  if (breakevenPct === null || !(breakevenPct > 0)) return null;
  return Math.round((breakevenPct * ratioPct) / 10) / 10;
}

/** 設定の割合（%）。おかしな値は初期値 */
export function parseRatioPct(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 10 && n <= 150 ? n : DEFAULT_TARGET_RATIO_PCT;
}

const acosOf = (cost: number, sales: number): number | null => (sales > 0 ? Math.round((cost * 1000) / sales) / 10 : null);
const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;

export type BudgetInput = {
  dailyBudget: number | null;
  /** 直近7日（きのうまで）の日ごとの広告費 */
  last7Costs: number[];
  cost14: number;
  sales14: number;
  orders14: number;
  targetPct: number | null;
  breakevenPct: number | null;
};
export type Proposal = { proposed: number; reason: string; basis: Record<string, number | string | null> };

export function budgetProposal(i: BudgetInput): Proposal | null {
  const b = i.dailyBudget;
  if (b === null || !(b > 0)) return null;
  const acos = acosOf(i.cost14, i.sales14);
  const capped = i.last7Costs.filter((c) => c >= b * BUDGET.cappedShare).length;
  const basis = { dailyBudget: b, cappedDays7: capped, cost14: i.cost14, sales14: i.sales14, orders14: i.orders14, acos14: acos, targetAcos: i.targetPct, breakevenAcos: i.breakevenPct };
  if (capped >= BUDGET.cappedDaysMin && i.orders14 >= BUDGET.ordersMin && acos !== null && i.targetPct !== null && acos <= i.targetPct) {
    const proposed = Math.ceil((b * BUDGET.raise) / BUDGET.step) * BUDGET.step;
    if (proposed > b)
      return {
        proposed,
        reason: `直近7日のうち${capped}日、予算の9割以上を使い切っています（予算切れで止まっている）。14日の ACOS ${acos}% は目標 ${i.targetPct}% 以下なので、予算を ${yen(b)} → ${yen(proposed)} に上げる案です。`,
        basis,
      };
  }
  const losing = i.breakevenPct !== null ? acos === null || acos > i.breakevenPct : acos === null;
  if (i.cost14 >= BUDGET.lowerCostMin && losing) {
    const proposed = Math.max(BUDGET.min, Math.floor((b * BUDGET.lower) / BUDGET.step) * BUDGET.step);
    if (proposed < b)
      return {
        proposed,
        reason:
          acos === null
            ? `14日で広告費 ${yen(i.cost14)} を使い、広告からの売上がありません。予算を ${yen(b)} → ${yen(proposed)} に下げる案です。`
            : `14日の ACOS ${acos}% が損益分岐 ${i.breakevenPct}% を超えています（広告費 ${yen(i.cost14)}）。予算を ${yen(b)} → ${yen(proposed)} に下げる案です。`,
        basis,
      };
  }
  return null;
}

export type StockInput = {
  state: string;
  /** 広告している機種と、いま売れる在庫（FBA の販売可能＋自社出荷できる完成品） */
  skus: { code: string; sellable: number }[];
  /** このキャンペーンを最後に止めた・再開したのが、このシステムの案（在庫切れ）か */
  pausedByStockProposal: boolean;
};

export function stockProposal(i: StockInput): { kind: "pause" | "resume"; reason: string; basis: Record<string, number | string | null> } | null {
  if (i.skus.length === 0) return null;
  const total = i.skus.reduce((s, x) => s + Math.max(0, x.sellable), 0);
  const list = i.skus.map((x) => `${x.code} ${Math.max(0, x.sellable)}台`).join("・");
  const basis = { sellable: total, skus: list };
  const state = i.state.toUpperCase();
  if (state === "ENABLED" && total === 0)
    return { kind: "pause", reason: `広告している機種の在庫がありません（${list}）。売れないのに広告費がかかるので、止める案です。`, basis };
  if (state === "PAUSED" && i.pausedByStockProposal && total > 0)
    return { kind: "resume", reason: `在庫切れで止めた広告です。在庫が戻った（${list}）ので、再開する案です。`, basis };
  return null;
}

export type ProposalKind = "budget" | "pause" | "resume" | "bid" | "keyword_add" | "keyword_negative";
export const PROPOSAL_KIND_LABEL: Record<ProposalKind, string> = {
  budget: "1日の予算",
  pause: "停止",
  resume: "再開",
  bid: "入札",
  keyword_add: "キーワードの追加",
  keyword_negative: "キーワードの除外",
};

/** 広告 API に送る中身（キャンペーンの予算・状態の変更）。SP・SB は Ads API v1、SD は従来の API */
export function campaignUpdateBody(product: AdProduct, campaignId: string, change: { dailyBudget?: number; state?: "ENABLED" | "PAUSED" }): unknown {
  if (product === "sd") {
    const row: Record<string, unknown> = { campaignId: Number(campaignId) };
    if (change.dailyBudget !== undefined) row.budget = change.dailyBudget;
    if (change.state) row.state = change.state.toLowerCase();
    return [row];
  }
  const row: Record<string, unknown> = { campaignId };
  if (change.dailyBudget !== undefined)
    row.budgets = [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: change.dailyBudget } } } }];
  if (change.state) row.state = change.state;
  return { campaigns: [row] };
}

/** 広告 API の返事が成功か（v1 は 207 の success/error、SD は [{code}]）。失敗なら理由 */
export function updateResult(product: AdProduct, body: unknown): { ok: true } | { ok: false; error: string } {
  if (product === "sd") {
    const first = Array.isArray(body) ? (body[0] as Record<string, unknown> | undefined) : undefined;
    if (first?.code === "SUCCESS") return { ok: true };
    return { ok: false, error: String(first?.description ?? first?.code ?? "広告 API の返事が読めません").slice(0, 200) };
  }
  const b = (body && typeof body === "object" ? body : {}) as { success?: unknown[]; error?: { errors?: { message?: unknown }[] }[] };
  if (Array.isArray(b.success) && b.success.length > 0) return { ok: true };
  const msg = b.error?.[0]?.errors?.[0]?.message;
  return { ok: false, error: (typeof msg === "string" ? msg : "広告 API の返事が読めません").slice(0, 200) };
}
