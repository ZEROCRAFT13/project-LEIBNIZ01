import type { LedgerRule } from "@/lib/listing/ledger-import-calc";

// 出品台帳をアプリで直すときの計算だけ（key の作り方・組み合わせ・ルールの確かめ）

const KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
export const EDIT_LIMITS = { combos: 500, axes: 12, rules: 200, name: 100 } as const;

/** 新しい key（英数字。前の台帳の key と重ならないよう、時刻と乱数から） */
export function newKey(prefix: string, now: number = Date.now(), rand: number = Math.random()): string {
  return `${prefix}${now.toString(36)}${Math.floor(rand * 36 ** 4).toString(36).padStart(4, "0")}`.slice(0, 40);
}

/** 子の構成の組み合わせの印（項目 id 順に「項目:部品」をつなぐ）。同じ組み合わせは作らない */
export function comboSig(sel: { axisId: number; partId: number }[]): string {
  return [...sel].sort((a, b) => a.axisId - b.axisId).map((x) => `${x.axisId}:${x.partId}`).join("|");
}

/** 項目ごとに選んだ部品の、すべての組み合わせ（多すぎたら null） */
export function combos(picks: { axisId: number; partIds: number[] }[], max: number = EDIT_LIMITS.combos): { axisId: number; partId: number }[][] | null {
  let out: { axisId: number; partId: number }[][] = [[]];
  for (const p of picks) {
    const ids = [...new Set(p.partIds)];
    if (ids.length === 0) return [];
    const next: { axisId: number; partId: number }[][] = [];
    for (const base of out) for (const id of ids) next.push([...base, { axisId: p.axisId, partId: id }]);
    if (next.length > max) return null;
    out = next;
  }
  return out;
}

/** 名前を整える（前後の空白・続く空白をまとめる）。空や長すぎるなら null */
export function cleanName(v: unknown, max: number = EDIT_LIMITS.name): string | null {
  const s = typeof v === "string" ? v.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
  return s && s.length <= max ? s : null;
}

/** 円の整数（空は null、だめなら "bad"） */
export function yenOrNull(v: unknown, lo: number, hi: number): number | null | "bad" {
  const t = String(v ?? "").normalize("NFKC").replace(/[,\s円¥]/g, "");
  if (t === "") return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= lo && n <= hi ? n : "bad";
}

export type RuleInput = { type: unknown; conds: { axis: unknown; parts: unknown[] }[]; slot?: unknown; part?: unknown; qty?: unknown; label?: unknown; amount?: unknown };

/**
 * ルールを確かめる。条件は「項目がこの部品のどれか」をすべて満たすとき。
 *   exclude … この組み合わせは作らない／cost … 原価に足す（円）／slot … 枠の部品を差し替える
 */
export function parseRule(
  r: RuleInput,
  ctx: { axes: { key: string; categoryKey: string }[]; partCat: Map<string, string>; slots: Map<string, string>; maxQty: (slot: string) => number },
  key: string,
): { ok: true; rule: LedgerRule } | { ok: false; message: string } {
  const type = r.type;
  if (type !== "exclude" && type !== "cost" && type !== "slot") return { ok: false, message: "ルールの種類を選んでください。" };
  const conds: LedgerRule["conds"] = [];
  for (const c of r.conds) {
    const axis = typeof c.axis === "string" ? c.axis : "";
    const a = ctx.axes.find((x) => x.key === axis);
    const parts = [...new Set(c.parts.filter((p): p is string => typeof p === "string" && KEY_RE.test(p)))];
    if (!a || parts.length === 0) continue;
    if (parts.some((p) => ctx.partCat.get(p) !== a.categoryKey)) return { ok: false, message: "条件の部品が、その項目の種類と合いません。" };
    conds.push({ axis, parts });
  }
  if (conds.length === 0) return { ok: false, message: "条件（項目と部品）を1つ以上選んでください。" };
  const label = typeof r.label === "string" ? r.label.normalize("NFKC").trim().slice(0, 40) : "";
  if (type === "exclude") return { ok: true, rule: { key, conds, type, slot: null, part: null, qty: null, label, amount: 0 } };
  if (type === "cost") {
    const amount = yenOrNull(r.amount, -10_000_000, 10_000_000);
    if (amount === null || amount === "bad" || amount === 0) return { ok: false, message: "足す原価を円の整数で入れてください（マイナスも可）。" };
    return { ok: true, rule: { key, conds, type, slot: null, part: null, qty: null, label: label || "加算", amount } };
  }
  const slot = typeof r.slot === "string" ? r.slot : "";
  const part = typeof r.part === "string" ? r.part : "";
  const slotCat = ctx.slots.get(slot);
  if (!slotCat) return { ok: false, message: "差し替える枠を選んでください。" };
  if (ctx.partCat.get(part) !== slotCat) return { ok: false, message: "差し替える部品が、枠の種類と合いません。" };
  const qty = Number(r.qty ?? 1);
  if (!Number.isInteger(qty) || qty < 1 || qty > ctx.maxQty(slot)) return { ok: false, message: `数は 1〜${ctx.maxQty(slot)} にしてください。` };
  return { ok: true, rule: { key, conds, type, slot, part, qty, label, amount: 0 } };
}
