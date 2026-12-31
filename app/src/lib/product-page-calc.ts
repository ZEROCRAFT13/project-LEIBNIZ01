import { normalizeCode } from "@/lib/codes";
import { ymd } from "@/lib/format";

// お客様が QR から開くページの、文字と日付の扱い（DB・通信なし。画面でもサーバーでも使える）

/** 製品シリアルの入力をそろえる（全角・小文字・区切りのハイフンを許す）。形がちがえば null */
export function parseProductSerial(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 60) return null;
  const s = normalizeCode(raw).replace(/-/g, "");
  return /^[2-9A-HJ-NP-Z]{12}$/.test(s) ? s : null;
}

/** QR の URL の # の後ろ（#k=製品シリアル）から、製品シリアルを取り出す */
export function serialFromHash(hash: string): string | null {
  return parseProductSerial(new URLSearchParams(hash.replace(/^#/, "")).get("k"));
}

/** 期限までの残り日数。期限の当日は 0（まだ保証の中）、過ぎたら負 */
export function daysLeft(end: string, today: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
}

export type WarrantyView =
  | { state: "active"; end: string; daysLeft: number }
  | { state: "expired"; end: string }
  /** FBA：どの注文か、いつ発送されたかがまだ分からない */
  | { state: "needs_order" }
  | { state: "before_shipping" };

export function warrantyView(end: string | null, viaFba: boolean, today: string): WarrantyView {
  if (end === null) return { state: viaFba ? "needs_order" : "before_shipping" };
  const left = daysLeft(end, today);
  return left >= 0 ? { state: "active", end: ymd(end), daysLeft: left } : { state: "expired", end: ymd(end) };
}

export type PagePart = { category: string; maker: string; name: string; modelNo: string; qty: number };

const partKey = (p: { category: string; maker: string; modelNo: string }) => JSON.stringify([p.category, p.maker, p.modelNo]);

/** 同じ部品は1行にまとめて数を出す（順番は最初に出たところ） */
export function groupParts(rows: Omit<PagePart, "qty">[]): PagePart[] {
  const out = new Map<string, PagePart>();
  for (const r of rows) {
    const key = partKey(r);
    const had = out.get(key);
    if (had) had.qty += 1;
    else out.set(key, { ...r, qty: 1 });
  }
  return [...out.values()];
}

export type PartWithSerials = PagePart & { serials: string[] };

/** 検査成績書の部品の一覧。同じ部品は1行にまとめ、シリアルを並べる。OS のシリアルはプロダクトキーのことがあるので、載せない */
export function groupPartsWithSerials(rows: (Omit<PagePart, "qty"> & { serial: string | null })[]): PartWithSerials[] {
  return groupParts(rows.map(({ category, maker, name, modelNo }) => ({ category, maker, name, modelNo }))).map((p) => ({
    ...p,
    serials: p.category === "os" ? [] : rows.flatMap((r) => (r.serial && partKey(r) === partKey(p) ? [r.serial] : [])),
  }));
}
