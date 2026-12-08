// freee の口座・明細（wallet_txns）を ZERO-BIT の形にする。DB を使わないので、そのままテストできる（仕様書 F8）

export type WalletableType = "bank_account" | "credit_card" | "wallet";
export type FreeeWalletable = { freeeId: number; type: WalletableType; name: string };
export type StatementLine = {
  freeeTxnId: number;
  txnDate: string;
  entrySide: "income" | "expense";
  amount: number;
  description: string;
};

const TYPES: readonly string[] = ["bank_account", "credit_card", "wallet"];
const isId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** 口座一覧（GET /api/1/walletables）。形のおかしいものは飛ばす */
export function mapWalletables(body: unknown): FreeeWalletable[] {
  const list = (body as { walletables?: unknown })?.walletables;
  if (!Array.isArray(list)) throw new Error("freee の口座一覧の形がちがいます。");
  return list.flatMap((w: { id?: unknown; type?: unknown; name?: unknown }) =>
    isId(w?.id) && typeof w.type === "string" && TYPES.includes(w.type)
      ? [{ freeeId: w.id, type: w.type as WalletableType, name: (typeof w.name === "string" && w.name.trim()) || `口座 ${w.id}` }]
      : [],
  );
}

/** 新しく見つけた口座を読むか：銀行・カードは読む。その他の決済口座（現金など）は読まない */
export function enabledByDefault(type: WalletableType): boolean {
  return type !== "wallet";
}

/**
 * 明細一覧（GET /api/1/wallet_txns）の1ページ。読むものと飛ばした数を返す。
 * 銀行の入金は読まない（振込人の名前が入るため）。形のおかしいもの・マイナスの額も飛ばす
 */
export function mapWalletTxns(body: unknown, type: WalletableType): { lines: StatementLine[]; skipped: number; count: number } {
  const list = (body as { wallet_txns?: unknown })?.wallet_txns;
  if (!Array.isArray(list)) throw new Error("freee の明細一覧の形がちがいます。");
  const lines: StatementLine[] = [];
  let skipped = 0;
  for (const t of list as { id?: unknown; date?: unknown; amount?: unknown; entry_side?: unknown; description?: unknown }[]) {
    const side = t?.entry_side;
    const ok =
      isId(t?.id) &&
      isYmd(t.date) &&
      typeof t.amount === "number" &&
      Number.isSafeInteger(t.amount) &&
      t.amount >= 0 &&
      (side === "income" || side === "expense") &&
      !(type === "bank_account" && side === "income");
    if (!ok) {
      skipped += 1;
      continue;
    }
    lines.push({
      freeeTxnId: t.id as number,
      txnDate: t.date as string,
      entrySide: side,
      amount: t.amount as number,
      description: typeof t.description === "string" ? t.description.normalize("NFKC").trim().slice(0, 500) : "",
    });
  }
  return { lines, skipped, count: list.length };
}

/** 銀行は出金だけを freee に頼む。カード・その他はすべて */
export function entrySideFilter(type: WalletableType): "expense" | null {
  return type === "bank_account" ? "expense" : null;
}

/** 読む期間：今日から days 日前まで（freee はあとから古い日付の明細を足すことがあるので、毎日さかのぼって読み直す） */
export function statementWindow(today: string, days: number): { startDate: string; endDate: string } {
  if (!isYmd(today)) throw new Error("日付の形がちがいます。");
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return { startDate: d.toISOString().slice(0, 10), endDate: today };
}
