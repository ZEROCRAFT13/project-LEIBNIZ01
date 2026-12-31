// 代表が画面で入札を変えるときの決まり。DB・通信を使わない。
//   ・入札は 2円以上の整数。1日の予算を超えない（1クリックで予算がなくなるため）
//   ・時間帯の自動運用の対象なら、変えるのは「基本の入札」。1クリックの上限も超えない
import { BID } from "@/lib/amazon-ads/proposal-calc";

export const BID_MAX = 10_000;

export type BidTarget = {
  targetId: string;
  label: string;
  groupName: string | null;
  /** 変えられる入札（円）。自動運用の対象なら基本の入札 */
  bid: number;
  /** いま Amazon に入っている入札（円）。自動運用の対象なら、時間帯で変わる */
  sent: number;
};
/** 画面から来る変更。from は画面に出ていた入札（ほかで変わっていないかを確かめる） */
export type BidChange = { targetId: string; from: number; to: number };

const MATCH: Record<string, string> = { EXACT: "完全一致", PHRASE: "フレーズ一致", BROAD: "部分一致" };
/** ターゲットの名前（オートのまとまりは日本語にする） */
export function targetLabel(type: string, expression: string, matchType: string | null): string {
  if (type === "keyword") return `${expression}${matchType ? `（${MATCH[matchType] ?? matchType}）` : ""}`;
  if (type === "theme") {
    if (/CLOSE/.test(expression)) return "オート：ほぼ一致";
    if (/LOOSE/.test(expression)) return "オート：おおまかな一致";
    if (/SUBSTITUTE/.test(expression)) return "オート：代替商品";
    if (/COMPLEMENT/.test(expression)) return "オート：補完商品";
  }
  return expression;
}

/** 画面から来た変更の一覧（JSON）を読む。形がちがえば null */
export function parseBidChanges(v: unknown): BidChange[] | null {
  let list: unknown;
  try {
    list = JSON.parse(typeof v === "string" ? v : "");
  } catch {
    return null;
  }
  if (!Array.isArray(list) || list.length === 0 || list.length > 1000) return null;
  const out: BidChange[] = [];
  for (const x of list) {
    const o = (x ?? {}) as Partial<BidChange>;
    if (typeof o.targetId !== "string" || !/^[0-9]{1,30}$/.test(o.targetId) || typeof o.from !== "number" || typeof o.to !== "number") return null;
    if (out.some((y) => y.targetId === o.targetId)) return null;
    out.push({ targetId: o.targetId, from: o.from, to: o.to });
  }
  return out;
}

/** 入札の額を確かめる。だめなら理由 */
export function checkBid(bid: number, o: { dailyBudget: number | null; maxBid: number | null }): string | null {
  if (!Number.isInteger(bid) || bid < BID.min || bid > BID_MAX) return `入札は ${BID.min}〜${BID_MAX.toLocaleString("ja-JP")}円の整数にしてください。`;
  if (o.dailyBudget !== null && bid > o.dailyBudget) return `入札 ${bid.toLocaleString("ja-JP")}円が1日の予算 ${o.dailyBudget.toLocaleString("ja-JP")}円を超えています。`;
  if (o.maxBid !== null && bid > o.maxBid) return `入札 ${bid.toLocaleString("ja-JP")}円が、時間帯の自動運用の1クリックの上限 ${o.maxBid.toLocaleString("ja-JP")}円を超えています。`;
  return null;
}

/** 割合で上げ下げした入札（円の整数、2円以上） */
export const scaleBid = (bid: number, pct: number): number => Math.max(BID.min, Math.round((bid * pct) / 100));

/** 入札の幅（例 50円、40〜80円） */
export function bidRange(bids: number[]): string {
  if (bids.length === 0) return "—";
  const [lo, hi] = [Math.min(...bids), Math.max(...bids)];
  return lo === hi ? `${lo.toLocaleString("ja-JP")}円` : `${lo.toLocaleString("ja-JP")}〜${hi.toLocaleString("ja-JP")}円`;
}

/** 1クリックあたりの広告費（円の整数）。クリックがなければ null */
export const avgCpc = (cost: number, clicks: number): number | null => (clicks > 0 ? Math.round(cost / clicks) : null);

/** 更新の返事から、変えられたターゲットの ID。SP・SB は success（ID か順番）、SD は順番に並んだ code */
export function updatedTargetIds(product: "sp" | "sb" | "sd", body: unknown, ids: string[]): string[] {
  if (product === "sd") return (Array.isArray(body) ? body : []).flatMap((x: { code?: unknown } | null, i) => (x?.code === "SUCCESS" && ids[i] ? [ids[i]] : []));
  const success = (body as { success?: { index?: unknown; target?: { targetId?: unknown } }[] } | null)?.success;
  return (Array.isArray(success) ? success : [])
    .map((s) => (s.target?.targetId !== undefined ? String(s.target.targetId) : typeof s.index === "number" ? ids[s.index] : undefined))
    .filter((x): x is string => x !== undefined && ids.includes(x));
}
