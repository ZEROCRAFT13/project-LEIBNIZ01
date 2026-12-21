// セールの決まり（広告運用 追加設計書 7章）。DB を使わない。
//   ・入札 ＝ 基本の入札 × 時間帯の割合 × セールの倍率（1つの処理で計算。1クリックの上限は超えない）
//   ・セールの日は、ふだんの判定の集計から外す
export const SALE = { minPct: 100, maxPct: 200, maxDays: 31 } as const;

export type SaleInput = { name: string; campaignIds: string[]; startsAt: Date; endsAt: Date; bidPct: number; budgetAdd: number };

/** 画面の入力を読む（日時は日本時間の "YYYY-MM-DDTHH:MM"） */
export function parseSaleForm(v: { name: unknown; campaignIds: unknown[]; starts: unknown; ends: unknown; bidPct: unknown; budgetAdd: unknown }, now: Date): { ok: true; sale: SaleInput } | { ok: false; message: string } {
  const name = typeof v.name === "string" ? v.name.trim() : "";
  if (name.length < 1 || name.length > 100) return { ok: false, message: "セールの名前を入れてください（100文字まで）。" };
  const ids = [...new Set(v.campaignIds.map(String).filter((x) => /^[0-9]{1,30}$/.test(x)))];
  if (ids.length === 0 || ids.length > 50) return { ok: false, message: "対象のキャンペーンを選んでください（50本まで）。" };
  const at = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x) ? new Date(`${x}:00+09:00`) : null);
  const startsAt = at(v.starts);
  const endsAt = at(v.ends);
  if (!startsAt || !endsAt || Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) return { ok: false, message: "開始と終了の日時を入れてください。" };
  if (endsAt <= startsAt) return { ok: false, message: "終了は開始より後にしてください。" };
  if (endsAt.getTime() - startsAt.getTime() > SALE.maxDays * 86_400_000) return { ok: false, message: `セールの期間は${SALE.maxDays}日までです。` };
  if (endsAt <= now) return { ok: false, message: "もう終わった期間です。" };
  const bidPct = Number(v.bidPct);
  if (!Number.isInteger(bidPct) || bidPct < SALE.minPct || bidPct > SALE.maxPct) return { ok: false, message: `入札の倍率は ${SALE.minPct}〜${SALE.maxPct}% で入れてください。` };
  const budgetAdd = v.budgetAdd === "" || v.budgetAdd == null ? 0 : Number(v.budgetAdd);
  if (!Number.isInteger(budgetAdd) || budgetAdd < 0 || budgetAdd > 1_000_000 || budgetAdd % 100 !== 0) return { ok: false, message: "1日の予算の上乗せは100円単位で入れてください（0なら上乗せしない）。" };
  return { ok: true, sale: { name, campaignIds: ids, startsAt, endsAt, bidPct, budgetAdd } };
}

/** 時間帯の割合にセールの倍率を掛けた割合（%） */
export function withSalePct(pacingPct: number, salePct: number | null): number {
  return salePct === null ? pacingPct : Math.round((pacingPct * salePct) / 100);
}

/** 日本時間の日付の一覧（セールの日の印。始まりの日から終わりの日まで） */
export function saleDates(startsAt: Date, endsAt: Date): string[] {
  const d = (t: Date) => new Date(t.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
  const out: string[] = [];
  const end = d(new Date(endsAt.getTime() - 1));
  for (let x = d(startsAt); x <= end; x = new Date(Date.parse(`${x}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)) out.push(x);
  return out;
}
