// 国内の仕入れの「明細と合計を直す」の計算と、入力の確かめ（docs/purchase-fix-design.md）。DB を使わないので、画面の見込みにもテストにも使える。
//   ・部品の行は変えない。部品以外の行（送料・値引き・ポイント・調整）と消費税だけを直す
//   ・合計は明細から計算し直し、振り分けも計算し直す。金額はすべて円の整数
import { MAX_LINES, MAX_UNIT_PRICE, allocateExtras, lineExclTax, splitTax10 } from "@/lib/purchase-calc";

export const EXTRA_KINDS = ["shipping", "discount", "points", "adjustment"] as const;
export type ExtraKind = (typeof EXTRA_KINDS)[number];
export const extraKindLabel: Record<ExtraKind, string> = { shipping: "送料・手数料など", discount: "値引き", points: "ポイント", adjustment: "調整" };

export type FixLine = {
  id: number;
  part: boolean;
  /** 部品以外の行の種類（前からある行は null。送料・手数料などと見なす） */
  kind: ExtraKind | null;
  description: string;
  qty: number;
  closedQty: number;
  unitPrice: number;
  unitTax: number;
  alloc: number;
};
export type FixCurrent = { total: number; tax: number; matched: number; lines: FixLine[] };

/** 画面から届く、部品以外の行（1行＝1つの金額）。amount は値引き・ポイントもプラスで入れる（調整だけマイナス可） */
export type ExtraInput = { id: number | null; kind: ExtraKind; description: string; amount: number };
export type FixInput = { extras: ExtraInput[]; tax: number | null; reason: string };

const signed = (kind: ExtraKind, amount: number) => (kind === "discount" || kind === "points" ? -amount : amount);

export function parseReason(raw: unknown): string | null {
  const reason = typeof raw === "string" ? raw.normalize("NFC").trim() : "";
  return reason.length >= 1 && reason.length <= 200 ? reason : null;
}

function intOf(v: unknown): number | null {
  const s = String(v ?? "").normalize("NFKC").replace(/[,\s円¥]/g, "").replace(/^[−‐―ー]/, "-");
  return /^-?\d{1,9}$/.test(s) ? Number(s) : null;
}

/** 画面の値を確かめる。消費税は空なら null（合計から計算する） */
export function parseFixInput(raw: { extras: unknown; tax: unknown; reason: unknown }): { ok: true; value: FixInput } | { ok: false; message: string } {
  if (!Array.isArray(raw.extras) || raw.extras.length > MAX_LINES) return { ok: false, message: "明細を読めませんでした。画面を読み込み直してください。" };
  const extras: ExtraInput[] = [];
  for (const [i, r] of raw.extras.entries()) {
    const row = (r ?? {}) as Record<string, unknown>;
    const kind = EXTRA_KINDS.find((k) => k === row.kind);
    if (!kind) return { ok: false, message: `${i + 1}行目：種類を選んでください。` };
    const amount = intOf(row.amount);
    if (amount === null || Math.abs(amount) > MAX_UNIT_PRICE || (kind !== "adjustment" && amount < 0)) return { ok: false, message: `${i + 1}行目：金額（税込）を円で入れてください。` };
    if (amount === 0 && kind !== "shipping") return { ok: false, message: `${i + 1}行目：0円の行は消してください。` };
    const description = (typeof row.description === "string" ? row.description.normalize("NFC").trim() : "") || extraKindLabel[kind];
    if (description.length > 100) return { ok: false, message: `${i + 1}行目：内容は100文字までです。` };
    extras.push({ id: Number.isSafeInteger(row.id) ? (row.id as number) : null, kind, description, amount });
  }
  const taxText = String(raw.tax ?? "").trim();
  const tax = taxText === "" ? null : intOf(taxText);
  if (taxText !== "" && (tax === null || tax < 0)) return { ok: false, message: "うち消費税は円の数字で入れてください（空なら合計から計算します）。" };
  const reason = parseReason(raw.reason);
  if (!reason) return { ok: false, message: "直す理由を入れてください（200文字まで）。" };
  return { ok: true, value: { extras, tax, reason } };
}

/** 直したあとの行。id がないものは新しい行。変わらない行は前のまま（数や種類も変えない） */
export type PlannedLine = Omit<FixLine, "id"> & { id: number | null };
export type FixPlan = { total: number; tax: number; lines: PlannedLine[]; removed: number[] };

/** 直したあとの明細・合計・消費税・振り分けを計算する。登録できない直し方なら理由を返す */
export function planFix(cur: FixCurrent, input: Pick<FixInput, "extras" | "tax">): { ok: true; plan: FixPlan } | { ok: false; message: string } {
  const old = new Map(cur.lines.filter((l) => !l.part).map((l) => [l.id, l]));
  const kept = new Set<number>();
  const extras: PlannedLine[] = [];
  for (const e of input.extras) {
    const o = e.id === null ? undefined : old.get(e.id);
    if (e.id !== null && (!o || kept.has(e.id))) return { ok: false, message: "明細がほかの画面で変わっています。画面を読み込み直してください。" };
    if (o) kept.add(o.id);
    const unitPrice = signed(e.kind, e.amount);
    if (o && (o.kind ?? "shipping") === e.kind && o.qty * o.unitPrice === unitPrice && o.description === e.description) extras.push(o);
    else extras.push({ id: o?.id ?? null, part: false, kind: e.kind, description: e.description, qty: 1, closedQty: 0, unitPrice, unitTax: splitTax10(unitPrice).tax, alloc: 0 });
  }
  const parts = cur.lines.filter((l) => l.part);
  if (parts.length + extras.length > MAX_LINES) return { ok: false, message: `明細は${MAX_LINES}行までです。` };
  const total = [...parts, ...extras].reduce((s, l) => s + l.qty * l.unitPrice, 0);
  if (total <= 0) return { ok: false, message: "合計が0円以下になります。金額を確かめてください。" };
  if (total < cur.matched) {
    return { ok: false, message: `明細と照合した額（${cur.matched.toLocaleString("ja-JP")}円）より小さくなります。先に「口座・カードの明細」で照合を外してください。` };
  }
  const tax = input.tax ?? splitTax10(total).tax;
  if (tax > total) return { ok: false, message: "うち消費税が合計より大きくなっています。" };

  const tooMuch = { ok: false as const, message: "値引きが部品の額（税抜）を超えます。金額を確かめてください。" };
  const extraExcl = extras.reduce((s, l) => s + l.qty * (l.unitPrice - l.unitTax), 0);
  if (-extraExcl > parts.reduce((s, l) => s + lineExclTax(l), 0)) return tooMuch;
  const allocs = allocateExtras([...parts, ...extras].map((l) => ({ partModelId: l.part ? l.id : null, qty: l.qty, unitPrice: l.unitPrice })));
  const newParts = parts.map((l, i) => ({ ...l, alloc: allocs[i] }));
  // 届かない分を閉じた行は、届く数だけで値引きを受け持つ
  if (newParts.some((l) => l.closedQty < l.qty && (l.qty - l.closedQty) * (l.unitPrice - l.unitTax) + l.alloc < 0)) return tooMuch;

  const removed = [...old.keys()].filter((id) => !kept.has(id));
  const same = removed.length === 0 && extras.every((l) => l.id !== null && l === old.get(l.id)) && total === cur.total && tax === cur.tax;
  if (same) return { ok: false, message: "変わったところがありません。" };
  return { ok: true, plan: { total, tax, lines: [...newParts, ...extras], removed } };
}
