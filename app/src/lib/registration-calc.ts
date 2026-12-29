// 製品登録の期限と入力の決め方（仕様書 F4）。DB・通信なし

/** 続けて合わなかったら止める回数と、止める時間 */
export const MISS_LIMIT = 5;
export const MISS_MINUTES = 60;
/** 発送の記録がこの日数たっても届かなければ、人に知らせる */
export const WAIT_DAYS = 3;

/** Amazon の注文番号（3桁-7桁-7桁）。全角・空白・ハイフンなしも受ける。形がちがえば null */
export function parseOrderNo(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 60) return null;
  const digits = raw.normalize("NFKC").replace(/[\s\-‐‑‒–—―−ー]/g, "");
  const m = digits.match(/^(\d{3})(\d{7})(\d{7})$/);
  return m && `${m[1]}-${m[2]}-${m[3]}`;
}

/** 1か月後の同じ日。その日がない月は月末（1/31 → 2/28） */
export function oneMonthLater(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

/** 登録できる最後の日。出荷日から1か月。受付を始める前に出荷した分は、始めた日から1か月 */
export function registrationDeadline(shippedOn: string, openedOn: string): string {
  return oneMonthLater(shippedOn < openedOn ? openedOn : shippedOn);
}
