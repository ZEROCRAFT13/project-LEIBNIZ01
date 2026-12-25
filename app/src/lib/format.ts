// 表示用の書式。日時はすべて日本時間で表示する

const dateFmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const dateTimeFmt = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

type Amount = number | null | undefined;

/** 下の4つの本体。空は「—」。minus が "−" なら、マイナスは ¥ の前に付く（"-" なら数字の前） */
function formatYen(amount: Amount, unit: "¥" | "円", minus: "-" | "−"): string {
  if (amount == null) return "—";
  const sign = minus === "−" && amount < 0 ? "−" : "";
  const digits = (minus === "−" ? Math.abs(amount) : amount).toLocaleString("ja-JP");
  return unit === "¥" ? `${sign}¥${digits}` : `${sign}${digits}円`;
}

// 書き方は4つ。マイナスの出し方がちがうので、まとめていない（docs/remaining-work.md の22番）

/** 円。例: ¥269,280。マイナスは ¥-1,000 */
export const yen = (amount: Amount): string => formatYen(amount, "¥", "-");
/** 円。例: ¥269,280。マイナスは −¥1,000 */
export const yenMinus = (amount: Amount): string => formatYen(amount, "¥", "−");
/** 円（文の中など）。例: 269,280円。マイナスは -1,000円 */
export const yenText = (amount: Amount): string => formatYen(amount, "円", "-");
/** 円（文の中など）。例: 269,280円。マイナスは −1,000円 */
export const yenTextMinus = (amount: Amount): string => formatYen(amount, "円", "−");

/** 日付。Date（日時）でも 'YYYY-MM-DD'（日付）でも受け取り、日本時間の 'YYYY-MM-DD' にする */
export function ymd(value: Date | string | null | undefined): string {
  if (value == null) return "—";
  if (typeof value === "string") return value.slice(0, 10);
  return dateFmt.format(value);
}

/** 日時。例: 2026-09-19 14:00 */
export function ymdHm(value: Date | null | undefined): string {
  if (value == null) return "—";
  return dateTimeFmt.format(value);
}

/** 日本時間の今日（'YYYY-MM-DD'） */
export function todayJst(now: Date = new Date()): string {
  return dateFmt.format(now);
}
