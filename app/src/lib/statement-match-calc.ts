// 口座・カードの明細と仕入れの照合の決め方（仕様書 F8「照合」）。DB を使わないので、そのままテストできる。
//   ・仕入先ごとに登録した「明細に出る名前」が摘要に含まれるか（全角半角・大小文字・空白をそろえて比べる）
//   ・日付：注文日から決めた日数（最初は14日）までの明細
//   ・金額：1つの明細 = 1つの注文の残り（ぴったり）、または注文の残りより小さい（発送ごとの請求の一部）
//   ・候補が1つだけで、金額がぴったりなら自動で照合する。それ以外は人が選ぶ

export const MATCH_WINDOW_DAYS = 14;

/** 摘要と名前をそろえる：全角英数は半角に、半角カナは全角に、英字は大文字に、空白は取る */
export function normalizeStatementText(s: string): string {
  return s.normalize("NFKC").toUpperCase().replace(/\s+/g, "");
}

/** 登録する名前：そろえて 2〜100 文字 */
export function parseStatementName(raw: string): { ok: true; value: string } | { ok: false; message: string } {
  const v = normalizeStatementText(raw);
  if (v.length < 2) return { ok: false, message: "明細に出る名前を2文字以上で入れてください。" };
  if (v.length > 100) return { ok: false, message: "明細に出る名前は100文字までです。" };
  return { ok: true, value: v };
}

export type StatementName = { supplierId: number; pattern: string };

/** 摘要に名前が含まれる仕入先（重なりなし） */
export function suppliersInDescription(description: string, names: StatementName[]): number[] {
  const d = normalizeStatementText(description);
  return [...new Set(names.filter((n) => n.pattern && d.includes(n.pattern)).map((n) => n.supplierId))];
}

export type MatchLine = { id: number; txnDate: string; amount: number; description: string };
export type MatchPurchase = { id: number; supplierId: number; orderedOn: string; total: number; matched: number };

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 日付が注文日から決めた日数のうちにあるか */
export function inWindow(orderedOn: string, txnDate: string, days = MATCH_WINDOW_DAYS): boolean {
  return txnDate >= orderedOn && txnDate <= addDays(orderedOn, days);
}

export type Candidates = {
  /** 摘要の名前で分かった仕入先（なければ空） */
  suppliers: number[];
  /** 残りがぴったりの仕入れ */
  exact: number[];
  /** 残りより小さい（発送ごとの請求の一部かもしれない）仕入れ。名前が合う仕入先のものだけ */
  partial: number[];
};

/**
 * 1つの明細の候補。名前が合う仕入先があれば、その仕入先の仕入れだけを見る。
 * 名前が合わなければ、残りがぴったりの仕入れだけを（人が選ぶ候補として）出す
 */
export function findCandidates(line: MatchLine, purchases: MatchPurchase[], names: StatementName[], days = MATCH_WINDOW_DAYS): Candidates {
  const suppliers = suppliersInDescription(line.description, names);
  const open = purchases.filter((p) => p.total - p.matched > 0 && inWindow(p.orderedOn, line.txnDate, days));
  const pool = suppliers.length > 0 ? open.filter((p) => suppliers.includes(p.supplierId)) : open;
  const exact = pool.filter((p) => p.total - p.matched === line.amount).map((p) => p.id);
  const partial = suppliers.length > 0 ? pool.filter((p) => p.total - p.matched > line.amount).map((p) => p.id) : [];
  return { suppliers, exact, partial };
}

/**
 * 自動で照合する組み合わせ。古い明細から順に、名前が合う仕入先の仕入れで、残りがぴったりのものが1つだけなら結ぶ
 * （ほかに額の大きい仕入れがあっても、ぴったりが1つなら結ぶ）。
 * 結んだ分は仕入れの残りから引いてから次の明細を見る（同じ仕入れに二重に結ばない）
 */
export function autoMatches(lines: MatchLine[], purchases: MatchPurchase[], names: StatementName[], days = MATCH_WINDOW_DAYS) {
  const state = purchases.map((p) => ({ ...p }));
  const out: { lineId: number; purchaseId: number }[] = [];
  const sorted = [...lines].sort((a, b) => (a.txnDate === b.txnDate ? a.id - b.id : a.txnDate < b.txnDate ? -1 : 1));
  for (const line of sorted) {
    const c = findCandidates(line, state, names, days);
    if (c.suppliers.length === 0 || c.exact.length !== 1) continue;
    const p = state.find((x) => x.id === c.exact[0])!;
    p.matched += line.amount;
    out.push({ lineId: line.id, purchaseId: p.id });
  }
  return out;
}
