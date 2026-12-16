// 出品台帳の子の構成から、機種の構成表（枠・数・使ってよい型番）を組み立てる決め方。DB を使わないので、そのままテストできる。
// 台帳と同じ決め方：
//   ① バリエーション項目の値（部品と数）
//   ② バリエーション項目にしない種類は、種類ごとに決めた数の枠（ケースファン1・2 など）。中身はシリーズの固定の部品
//   ③ ルール：条件（項目の値）にすべて合えば、枠の部品を差し替える／組み合わせ不可にする
//   ④ この構成だけの指定（'-' は入れない）がいちばん強い
// 機種の枠の名前は部品の種類から決める（CPU・GPU・MB・MEMORY…。同じ種類が2つ目なら _2）。組立の記録は枠を名前で持つので、名前は毎回同じになるようにする。

import type { LedgerRule } from "@/lib/listing/ledger-import-calc";

export type CompCategory = { key: string; name: string; partCategory: string; maxQty: number; slots: number };
export type CompPart = { id: number; key: string; name: string; categoryKey: string };
export type CompSeries = {
  name: string;
  axes: { id: number; key: string; name: string; categoryKey: string }[];
  fixed: { slotKey: string; partId: number; qty: number }[];
  rules: LedgerRule[];
};
export type CompChild = {
  sel: { axisId: number; partId: number; qty: number }[];
  overrides: { fx?: Record<string, string>; fq?: Record<string, number> };
};

export type ResolvedSlot = { slotKey: string; categoryKey: string; partId: number; qty: number; fromAxis: boolean };
export type Resolved = { excluded: boolean; missingAxes: string[]; slots: ResolvedSlot[]; /** ルールで足す原価 */ extras: { label: string; amount: number }[] };

const clamp = (n: number, max: number) => Math.max(1, Math.min(max, Math.round(n) || 1));

/** 子の構成の中身（使う部品と数）を決める */
export function resolveComposition(categories: CompCategory[], parts: Map<number, CompPart>, series: CompSeries, child: CompChild): Resolved {
  const catBy = new Map(categories.map((c) => [c.key, c]));
  const partByKey = new Map([...parts.values()].map((p) => [p.key, p]));
  const selBy = new Map(child.sel.map((x) => [x.axisId, x]));
  const missingAxes = series.axes.filter((a) => !selBy.has(a.id) || !parts.has(selBy.get(a.id)!.partId)).map((a) => a.name);
  // ② 枠：バリエーション項目に使っていない種類ごとに、決めた数だけ
  const axisCats = new Set(series.axes.map((a) => a.categoryKey));
  const defs: { key: string; categoryKey: string }[] = [];
  for (const c of categories) {
    if (axisCats.has(c.key)) continue;
    for (let i = 0; i < c.slots; i++) defs.push({ key: i === 0 ? c.key : `${c.key}~${i + 1}`, categoryKey: c.key });
  }
  const defBy = new Map(defs.map((d) => [d.key, d]));
  const slots = new Map<string, { partId: number; qty: number }>();
  for (const f of series.fixed) if (defBy.has(f.slotKey) && parts.has(f.partId)) slots.set(f.slotKey, { partId: f.partId, qty: clamp(f.qty, catBy.get(defBy.get(f.slotKey)!.categoryKey)?.maxQty ?? 1) });
  // ③ ルール
  const axisByKey = new Map(series.axes.map((a) => [a.key, a]));
  let excluded = false;
  const extras: { label: string; amount: number }[] = [];
  for (const r of series.rules) {
    const hit = r.conds.length > 0 && r.conds.every((c) => {
      const a = axisByKey.get(c.axis);
      const s = a ? selBy.get(a.id) : undefined;
      const p = s ? parts.get(s.partId) : undefined;
      return !!p && c.parts.includes(p.key);
    });
    if (!hit) continue;
    if (r.type === "exclude") excluded = true;
    else if (r.type === "cost") extras.push({ label: r.label || "加算", amount: r.amount });
    else if (r.type === "slot" && r.slot && r.part) {
      const d = defBy.get(r.slot);
      const p = partByKey.get(r.part);
      if (d && p) slots.set(d.key, { partId: p.id, qty: clamp(r.qty ?? slots.get(d.key)?.qty ?? 1, catBy.get(d.categoryKey)?.maxQty ?? 1) });
    }
  }
  // ④ この構成だけの指定
  for (const d of defs) {
    const v = child.overrides.fx?.[d.key];
    if (v === "-") {
      slots.delete(d.key);
      continue;
    }
    const p = v ? partByKey.get(v) : undefined;
    if (p) slots.set(d.key, { partId: p.id, qty: slots.get(d.key)?.qty ?? 1 });
    const q = child.overrides.fq?.[d.key];
    if (q != null && slots.has(d.key)) slots.set(d.key, { ...slots.get(d.key)!, qty: clamp(q, catBy.get(d.categoryKey)?.maxQty ?? 1) });
  }
  const out: ResolvedSlot[] = [];
  for (const a of series.axes) {
    const s = selBy.get(a.id);
    if (s && parts.has(s.partId)) out.push({ slotKey: `axis:${a.key}`, categoryKey: a.categoryKey, partId: s.partId, qty: s.qty, fromAxis: true });
  }
  for (const d of defs) {
    const s = slots.get(d.key);
    if (s) out.push({ slotKey: d.key, categoryKey: d.categoryKey, partId: s.partId, qty: s.qty, fromAxis: false });
  }
  return { excluded, missingAxes, slots: out, extras };
}

export type SkuSlotPlan = { slot: string; category: string; qty: number; required: boolean; anyPart: boolean; options: number[] };

const SLOT_NAME: Record<string, string> = {
  cpu: "CPU", gpu: "GPU", motherboard: "MB", memory: "MEMORY", ssd: "SSD", psu: "PSU", cooler: "COOLER", case: "CASE", fan: "FAN", os: "OS", other: "OTHER",
};
const SLOT_ORDER = ["cpu", "gpu", "motherboard", "memory", "ssd", "psu", "cooler", "case", "fan", "os", "other"];

/**
 * 機種の構成表にする。並びは部品の種類の順（CPU・GPU・MB…）。
 * 使ってよい型番は、出品用の部品にひもづけた型番（なければ空。人が出品台帳で型番をひもづける）。
 * 最後に、ふだんの機種と同じ自由枠（EXTRA。登録済みの部品なら何でも、付けなくてもよい）を足す。
 */
export function skuSlotsFor(resolved: ResolvedSlot[], categories: CompCategory[], modelsByPart: Map<number, number[]>): SkuSlotPlan[] {
  const catBy = new Map(categories.map((c) => [c.key, c]));
  const rows = resolved
    .map((s, i) => ({ s, i, pc: catBy.get(s.categoryKey)?.partCategory ?? "other" }))
    .sort((a, b) => SLOT_ORDER.indexOf(a.pc) - SLOT_ORDER.indexOf(b.pc) || a.i - b.i);
  const used = new Map<string, number>();
  const out: SkuSlotPlan[] = rows.map(({ s, pc }) => {
    const base = SLOT_NAME[pc] ?? "OTHER";
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return { slot: n === 1 ? base : `${base}_${n}`, category: pc, qty: s.qty, required: true, anyPart: false, options: [...(modelsByPart.get(s.partId) ?? [])].sort((a, b) => a - b) };
  });
  out.push({ slot: "EXTRA", category: "other", qty: 5, required: false, anyPart: true, options: [] });
  return out;
}

/** 機種の名前：シリーズ名と、バリエーション項目の部品（数つき） */
export function skuNameFor(seriesName: string, resolved: ResolvedSlot[], parts: Map<number, CompPart>): string {
  const items = resolved.filter((s) => s.fromAxis).map((s) => `${parts.get(s.partId)?.name ?? "?"}${s.qty > 1 ? `×${s.qty}` : ""}`);
  return `${seriesName} ${items.join(" / ")}`.trim().slice(0, 100);
}

export type CurrentSlot = { id: number; slot: string; category: string; qty: number; required: boolean; anyPart: boolean; options: number[] };
export type SlotChanges = {
  add: SkuSlotPlan[];
  remove: CurrentSlot[];
  update: { id: number; slot: string; qty: number; required: boolean }[];
  options: { id: number; slot: string; add: number[]; remove: number[] }[];
  same: boolean;
};

/** 今の構成表から、決めた構成表にするための差分。同じ名前・同じ種類の枠は残して、数と型番だけ直す */
export function planSlotChanges(current: CurrentSlot[], desired: SkuSlotPlan[]): SlotChanges {
  const cur = new Map(current.map((c) => [c.slot, c]));
  const want = new Map(desired.map((d) => [d.slot, d]));
  const add: SkuSlotPlan[] = [];
  const remove: CurrentSlot[] = [];
  const update: SlotChanges["update"] = [];
  const options: SlotChanges["options"] = [];
  for (const c of current) {
    const d = want.get(c.slot);
    if (!d || d.category !== c.category || d.anyPart !== c.anyPart) remove.push(c);
  }
  for (const d of desired) {
    const c = cur.get(d.slot);
    if (!c || c.category !== d.category || c.anyPart !== d.anyPart) {
      add.push(d);
      continue;
    }
    if (c.qty !== d.qty || c.required !== d.required) update.push({ id: c.id, slot: c.slot, qty: d.qty, required: d.required });
    const have = new Set(c.options);
    const need = new Set(d.options);
    const a = d.options.filter((x) => !have.has(x));
    const r = c.options.filter((x) => !need.has(x));
    // 型番がまだひもづいていない枠は、今の型番を消さない（人が機種の画面で入れた型番を残す）
    if (d.options.length === 0) continue;
    if (a.length > 0 || r.length > 0) options.push({ id: c.id, slot: c.slot, add: a, remove: r });
  }
  return { add, remove, update, options, same: add.length + remove.length + update.length + options.length === 0 };
}

/** 固定の部品の枠の呼び名（台帳と同じ：枠が2つ以上ある種類は「ケースファン1」「ケースファン2」） */
export function slotDefName(categories: CompCategory[], slotKey: string): string {
  const [key, n] = slotKey.split("~");
  const c = categories.find((x) => x.key === key);
  if (!c) return slotKey;
  return c.slots > 1 ? `${c.name}${n ?? "1"}` : c.name;
}
