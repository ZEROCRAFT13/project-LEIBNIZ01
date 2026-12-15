// ホーム（今日やること）の組み立て方（DB を使わない）。

/** ToDo の説明の中の画面の場所（「…：/purchases/drafts」）を取り出す。なければ ToDo の画面 */
export function taskHref(description: string | null): string {
  const m = description?.match(/(?:^|[\s：:（(])(\/[a-z][a-z0-9/_-]*)(?=$|[\s）)、。])/);
  return m ? m[1] : "/todo";
}

/**
 * FBA の在庫の棒：FBA にある分と、輸送中・組立中の分を、目標（補充の目安までの数）に対する割合（%）で出す。
 * 目標が 0 なら、在庫があれば満タンにする
 */
export function restockMeter(fba: number, coming: number, perDay: number, targetDays: number): { fbaPct: number; comingPct: number } {
  const target = Math.max(perDay * targetDays, fba + coming, 1);
  const pct = (n: number) => Math.round((Math.max(0, n) * 100) / target);
  const fbaPct = Math.min(100, pct(fba));
  return { fbaPct, comingPct: Math.min(100 - fbaPct, pct(coming)) };
}

/** 円（マイナスは −¥1,000） */
export function money(n: number): string {
  if (n === 0) return "¥0";
  return `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
}

/** 日本時間の「12月15日（火）16:30」 */
export function nowLabel(now: Date = new Date()): string {
  const f = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
  const p = Object.fromEntries(f.formatToParts(now).map((x) => [x.type, x.value]));
  return `${p.month}月${p.day}日（${p.weekday}）${p.hour}:${p.minute}`;
}
