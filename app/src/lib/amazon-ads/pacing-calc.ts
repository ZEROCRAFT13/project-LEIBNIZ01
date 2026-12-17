// 広告の自動運用の決め方（仕様書 F14、CLAUDE.md ルール4の例外）。DB・通信を使わないので、そのままテストできる。
//   ・時間帯で入札の割合（基本の入札に対する%）を決める：夜（初期 17〜23時）は厚く、朝〜昼は控えめ、深夜はいちばん絞る。止めない
//   ・予算の使い具合（今日の予算の何%を使ったか）を目安と比べて、使いすぎなら下げ、余っていれば上げる
//   ・割合は min_pct〜max_pct（初期 50〜150%）の範囲。入札は1クリックの上限（max_bid）も超えない。予算の額は変えない

export type PacingRule = { peakStart: number; peakEnd: number; minPct: number; maxPct: number; maxBid: number | null };
export const PACING_DEFAULT = { peakStart: 17, peakEnd: 23, minPct: 50, maxPct: 150 } as const;
/** 深夜の終わり（この時から朝の時間帯） */
export const MORNING_START = 7;

export type Period = "late_night" | "day" | "peak";
export const PERIOD_LABEL: Record<Period, string> = { late_night: "深夜（絞る）", day: "朝〜昼（控えめ）", peak: "夜（厚く）" };

export function periodOf(hour: number, r: Pick<PacingRule, "peakStart" | "peakEnd">): Period {
  if (hour >= r.peakStart && hour < r.peakEnd) return "peak";
  if (hour >= MORNING_START && hour < r.peakStart) return "day";
  return "late_night";
}

const round5 = (n: number) => Math.round(n / 5) * 5;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** 時間帯ごとの割合のもと：夜＝上限の20ポイント下（上げる余地を残す）、朝〜昼＝下限の20ポイント上、深夜＝下限 */
export function basePct(period: Period, r: Pick<PacingRule, "minPct" | "maxPct">): number {
  if (period === "peak") return clamp(r.maxPct - 20, 100, r.maxPct);
  if (period === "day") return clamp(r.minPct + 20, r.minPct, 100);
  return r.minPct;
}

/**
 * その時刻までに使っていてよい予算の目安（%）：深夜は 5%、朝〜昼で 30% まで、夜で 95% まで、夜のあとは 100%。
 * 夜に厚く使い、朝のうちに使い切らないための線
 */
export function expectedUsagePct(hour: number, minute: number, r: Pick<PacingRule, "peakStart" | "peakEnd">): number {
  const h = hour + minute / 60;
  if (h < MORNING_START) return 5;
  if (h < r.peakStart) return Math.round(5 + ((h - MORNING_START) / (r.peakStart - MORNING_START)) * 25);
  if (h < r.peakEnd) return Math.round(30 + ((h - r.peakStart) / (r.peakEnd - r.peakStart)) * 65);
  return 100;
}

export type PacingDecision = { pct: number; period: Period; expected: number; reason: string };

/**
 * その時の割合を決める。使い具合が目安より 15 ポイント以上多ければ 20 下げ、5 以上多ければ 10 下げる。
 * 少なければ同じだけ上げる（深夜は上げない）。予算をほぼ使い切っていれば（98% 以上）そのまま
 */
export function pacingDecision(hour: number, minute: number, usagePct: number | null, r: PacingRule): PacingDecision {
  const period = periodOf(hour, r);
  const expected = expectedUsagePct(hour, minute, r);
  let pct = basePct(period, r);
  let why = PERIOD_LABEL[period];
  if (usagePct !== null && usagePct < 98) {
    const diff = usagePct - expected;
    if (diff >= 15) pct -= 20;
    else if (diff >= 5) pct -= 10;
    else if (period !== "late_night" && diff <= -15) pct += 20;
    else if (period !== "late_night" && diff <= -5) pct += 10;
    if (diff >= 5) why += "・使いすぎなので下げる";
    else if (period !== "late_night" && diff <= -5) why += "・余っているので上げる";
  } else if (usagePct !== null) {
    why += "・予算をほぼ使い切った";
  }
  pct = clamp(round5(pct), r.minPct, r.maxPct);
  const usageText = usagePct === null ? "使い具合は読めず" : `使い具合 ${Math.round(usagePct)}%（目安 ${expected}%）`;
  return { pct, period, expected, reason: `${why}。${hour}時、${usageText} → 基本の入札の ${pct}%` };
}

/** 入札＝基本の入札 × 割合（円の整数に丸める）。2円以上、1クリックの上限（あれば）以下 */
export function pacedBid(base: number, pct: number, maxBid: number | null): number {
  const b = Math.round((base * pct) / 100);
  return clamp(b, 2, maxBid ?? 10_000);
}

/** 日本時間の時と分 */
export function jstHourMinute(now: Date): { hour: number; minute: number } {
  const t = new Date(now.getTime() + 9 * 3_600_000);
  return { hour: t.getUTCHours(), minute: t.getUTCMinutes() };
}

/** 予算の使い具合の返事を読む：[{campaignId, budgetUsagePercent, budget}] */
export function parseBudgetUsage(body: unknown): { campaignId: string; usagePct: number; budget: number | null }[] {
  const list = (body as { success?: unknown } | null)?.success;
  const out: { campaignId: string; usagePct: number; budget: number | null }[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const o = (x ?? {}) as { campaignId?: unknown; budgetUsagePercent?: unknown; budget?: unknown };
    const id = typeof o.campaignId === "number" ? String(o.campaignId) : typeof o.campaignId === "string" ? o.campaignId : "";
    const u = typeof o.budgetUsagePercent === "number" ? o.budgetUsagePercent : typeof o.budgetUsagePercent === "string" ? Number(o.budgetUsagePercent) : NaN;
    if (!/^[0-9]{1,30}$/.test(id) || !Number.isFinite(u) || u < 0) continue;
    const b = typeof o.budget === "number" && Number.isFinite(o.budget) && o.budget >= 0 ? Math.round(o.budget) : null;
    out.push({ campaignId: id, usagePct: Math.round(u * 100) / 100, budget: b });
  }
  return out;
}

/**
 * 今日の使った額（目安）＝ 1日の予算 × 使い具合（%）。円の整数（四捨五入）。
 * 予算は読んだときの Amazon の予算（なければ写しの予算）。どちらもなければ null
 */
export function spendFromUsage(usagePct: number | null, budget: number | null): number | null {
  if (usagePct === null || !Number.isFinite(usagePct) || usagePct < 0 || budget === null || !Number.isFinite(budget) || budget < 0) return null;
  return Math.round((budget * usagePct) / 100);
}

/** ルールの入力を確かめる（画面から） */
export function parsePacingForm(f: { peakStart: unknown; peakEnd: unknown; minPct: unknown; maxPct: unknown; campaignIds: unknown[] }):
  | { ok: true; value: { peakStart: number; peakEnd: number; minPct: number; maxPct: number; campaignIds: string[] } }
  | { ok: false; message: string } {
  const int = (v: unknown) => (typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : typeof v === "number" && Number.isInteger(v) ? v : NaN);
  const peakStart = int(f.peakStart);
  const peakEnd = int(f.peakEnd);
  const minPct = int(f.minPct);
  const maxPct = int(f.maxPct);
  if (!(peakStart >= 0 && peakStart <= 23 && peakEnd >= 1 && peakEnd <= 24 && peakEnd > peakStart)) return { ok: false, message: "夜の時間帯は 0〜24時の中で、始まりを終わりより前にしてください。" };
  if (!(peakStart >= MORNING_START)) return { ok: false, message: `夜の時間帯は ${MORNING_START}時より後にしてください（それより前は深夜として絞ります）。` };
  if (!(minPct >= 10 && minPct <= 100)) return { ok: false, message: "下げてよい幅は 10〜100% にしてください。" };
  if (!(maxPct >= 100 && maxPct <= 300)) return { ok: false, message: "上げてよい幅は 100〜300% にしてください。" };
  const ids = [...new Set(f.campaignIds.filter((x): x is string => typeof x === "string" && /^[0-9]{1,30}$/.test(x)))];
  if (ids.length === 0 || ids.length > 50) return { ok: false, message: "自動運用するキャンペーンを1〜50個選んでください。" };
  return { ok: true, value: { peakStart, peakEnd, minPct, maxPct, campaignIds: ids } };
}
