// スペック指名の語句（広告運用 追加設計書 8章）。DB を使わない。
//   ・出品台帳・機種の名前から読んだ CPU・GPU の名前に、PC を表す言葉（ゲーミングPC・デスクトップ など）を組み合わせる（プログラム）
//   ・「GPU＋言葉」「CPU＋言葉」「GPU＋CPU」。完全一致。1つの広告に最初30個まで
//   ・Claude の案（5個まで）とは別に数える。役割が「広告しない」の機種は使わない
import type { DraftKeyword } from "@/lib/amazon-ads/create-calc";

export const SPEC_WORDS = ["ゲーミングPC", "デスクトップ"] as const;
export const SPEC_MAX = 30;

const clean = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim();

export function specKeywords(specs: { cpu: string | null; gpu: string | null }[], words: readonly string[] = SPEC_WORDS, max = SPEC_MAX): DraftKeyword[] {
  const out: string[] = [];
  const add = (k: string) => {
    const v = clean(k);
    if (v.length >= 3 && v.length <= 80 && !out.some((x) => x.toLowerCase() === v.toLowerCase())) out.push(v);
  };
  const gpus = [...new Set(specs.map((s) => s.gpu).filter((x): x is string => !!x).map(clean))];
  const cpus = [...new Set(specs.map((s) => s.cpu).filter((x): x is string => !!x).map(clean))];
  for (const g of gpus) for (const w of words) add(`${g} ${w}`);
  for (const c of cpus) for (const w of words) add(`${c} ${w}`);
  for (const g of gpus) for (const c of cpus) add(`${g} ${c}`);
  return out.slice(0, max).map((keyword) => ({ keyword, matchType: "EXACT" as const, bid: null }));
}

/**
 * 本数の上限（追加設計書 6章）：1本のキャンペーンに置く1日の予算の最低（平均のクリック単価 × 10、100円単位で切り上げ）。
 * クリックが50回より少なければ出さない（null）
 */
export function minBudgetPerCampaign(clicks: number, cost: number): number | null {
  if (clicks < 50 || cost <= 0) return null;
  return Math.ceil(((cost / clicks) * 10) / 100) * 100;
}
