// 製品登録で延びる保証の長さ（DB では「180 days」「12 months」の形）。DB・通信なし

export type ExtensionUnit = "days" | "months";
export const EXTENSION_MAX: Record<ExtensionUnit, number> = { days: 3650, months: 120 };

export function splitExtension(v: string | null): { n: number; unit: ExtensionUnit } | null {
  const m = v?.match(/^(\d{1,4}) (days|months)$/);
  return m ? { n: Number(m[1]), unit: m[2] as ExtensionUnit } : null;
}

/** 画面の言葉（「180日」「12か月」）にする */
export function extensionLabel(v: string | null): string | null {
  const e = splitExtension(v);
  return e && `${e.n}${e.unit === "days" ? "日" : "か月"}`;
}

/** 画面の入力を DB の形にする。数が空なら null（標準を使う） */
export function parseExtension(n: unknown, unit: unknown): { ok: true; value: string | null } | { ok: false; message: string } {
  const s = typeof n === "string" ? n.normalize("NFKC").trim() : "";
  if (s === "") return { ok: true, value: null };
  if (unit !== "days" && unit !== "months") return { ok: false, message: "日か月かを選んでください。" };
  const max = EXTENSION_MAX[unit];
  if (!/^\d{1,4}$/.test(s) || Number(s) > max) return { ok: false, message: `0〜${max} の整数で入れてください。` };
  return { ok: true, value: `${Number(s)} ${unit}` };
}
