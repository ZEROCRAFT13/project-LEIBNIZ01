// 輸入の買い付けの諸費用を、商品の行に振り分ける（仕様書 F7「原価（管理会計）」）。DB を使わないので、そのままテストできる。
//   ・国際送料：箱の容積（全部の型番に容積があれば）→ なければ重さ → なければ数
//   ・関税：全部の商品の行に書類の品目ごとの額（duty_amount）があれば、その比 → なければ商品代の金額
//   ・中国国内の送料・代行手数料・通関手数料・その他：商品代の金額
//   ・輸入消費税：原価に入れない（振り分けない）
//   ・諸費用の行ごとに振り分けてから、商品の行ごとに足す。円未満は切り捨て、余りは端数の大きい行から1円ずつ
import { allocate } from "@/lib/purchase-calc";

export const COST_KINDS = ["cn_shipping", "agent_fee", "intl_shipping", "duty", "customs_fee", "import_vat", "other"] as const;
export type CostKind = (typeof COST_KINDS)[number];

export const costKindLabel: Record<CostKind, string> = {
  cn_shipping: "中国国内の送料",
  agent_fee: "代行手数料",
  intl_shipping: "国際送料",
  duty: "関税",
  customs_fee: "通関手数料",
  import_vat: "輸入消費税",
  other: "その他の諸費用",
};

export type ImportGoodsLine = {
  qty: number;
  /** 商品代（円・行の合計） */
  goods: number;
  /** 型番の1個分の箱の容積（mL）・重さ（g）。分からなければ null */
  volumeMl: number | null;
  weightG: number | null;
  /** 書類にある品目ごとの関税（円）。なければ null */
  duty: number | null;
};
export type ImportCost = { kind: CostKind; amount: number };
export type Basis = "volume" | "weight" | "qty" | "duty" | "goods" | "none";

export const basisLabel: Record<Basis, string> = {
  volume: "箱の容積",
  weight: "箱の重さ",
  qty: "数",
  duty: "書類の関税の額",
  goods: "商品代の金額",
  none: "原価に入れない",
};

/** 諸費用の種類ごとの振り分けの基準 */
export function basisFor(kind: CostKind, lines: ImportGoodsLine[]): Basis {
  if (kind === "import_vat") return "none";
  if (kind === "intl_shipping") {
    if (lines.every((l) => l.volumeMl !== null)) return "volume";
    if (lines.every((l) => l.weightG !== null)) return "weight";
    return "qty";
  }
  if (kind === "duty" && lines.every((l) => l.duty !== null) && lines.some((l) => (l.duty ?? 0) > 0)) return "duty";
  return "goods";
}

function weights(basis: Basis, lines: ImportGoodsLine[]): number[] {
  switch (basis) {
    case "volume":
      return lines.map((l) => l.qty * (l.volumeMl ?? 0));
    case "weight":
      return lines.map((l) => l.qty * (l.weightG ?? 0));
    case "duty":
      return lines.map((l) => l.duty ?? 0);
    case "qty":
      return lines.map((l) => l.qty);
    default:
      return lines.map((l) => l.goods);
  }
}

/**
 * 商品の行ごとの振り分け額（輸入消費税を除く諸費用の合計とぴったり合う）と、諸費用ごとの基準。
 * 商品の行がなければ振り分けない
 */
export function allocateImportCosts(
  lines: ImportGoodsLine[],
  costs: ImportCost[],
): { perLine: number[]; bases: { kind: CostKind; amount: number; basis: Basis }[]; total: number } {
  const perLine = lines.map(() => 0);
  const bases = costs.map((c) => ({ ...c, basis: lines.length === 0 ? ("none" as Basis) : basisFor(c.kind, lines) }));
  for (const c of bases) {
    if (c.basis === "none") continue;
    allocate(c.amount, weights(c.basis, lines)).forEach((v, i) => (perLine[i] += v));
  }
  return { perLine, bases, total: perLine.reduce((a, b) => a + b, 0) };
}

/** 諸費用の額：1〜1億円の整数（全角・カンマ・円も読む） */
export function parseCostAmount(raw: string): { ok: true; value: number } | { ok: false; message: string } {
  const v = raw.normalize("NFKC").replace(/[,\s円¥]/g, "");
  if (!/^\d{1,9}$/.test(v) || Number(v) < 1 || Number(v) > 100_000_000) return { ok: false, message: "額を円の整数（1〜100,000,000）で入れてください。" };
  return { ok: true, value: Number(v) };
}

/** 書類の品目ごとの関税：空なら null、0 以上の整数 */
export function parseDuty(raw: string): { ok: true; value: number | null } | { ok: false; message: string } {
  const v = raw.normalize("NFKC").replace(/[,\s円¥]/g, "");
  if (v === "") return { ok: true, value: null };
  if (!/^\d{1,9}$/.test(v)) return { ok: false, message: "関税の額を円の整数で入れてください（なければ空）。" };
  return { ok: true, value: Number(v) };
}
