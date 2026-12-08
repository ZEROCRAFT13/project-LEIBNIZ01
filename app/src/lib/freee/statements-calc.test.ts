// freee の明細を ZERO-BIT の形にする（ダミーの明細）
import { describe, expect, it } from "vitest";
import { enabledByDefault, entrySideFilter, mapWalletables, mapWalletTxns, statementWindow } from "@/lib/freee/statements-calc";

describe("freee の口座", () => {
  it("銀行・カード・その他を読み、形のおかしいものは飛ばす。名前がなければ番号で", () => {
    expect(
      mapWalletables({
        walletables: [
          { id: 1, type: "bank_account", name: "テスト銀行 普通" },
          { id: 2, type: "credit_card", name: " " },
          { id: 3, type: "wallet", name: "現金" },
          { id: 4, type: "crypto", name: "?" },
          { id: "5", type: "bank_account", name: "?" },
        ],
      }),
    ).toEqual([
      { freeeId: 1, type: "bank_account", name: "テスト銀行 普通" },
      { freeeId: 2, type: "credit_card", name: "口座 2" },
      { freeeId: 3, type: "wallet", name: "現金" },
    ]);
    expect(() => mapWalletables({})).toThrow();
  });

  it("銀行・カードは最初から読む。その他の決済口座は読まない。銀行は出金だけを頼む", () => {
    expect(enabledByDefault("bank_account")).toBe(true);
    expect(enabledByDefault("credit_card")).toBe(true);
    expect(enabledByDefault("wallet")).toBe(false);
    expect(entrySideFilter("bank_account")).toBe("expense");
    expect(entrySideFilter("credit_card")).toBeNull();
  });
});

describe("freee の明細", () => {
  const body = {
    wallet_txns: [
      { id: 11, date: "2026-11-20", amount: 12980, entry_side: "expense", description: "ﾃｽﾄｼｮｯﾌﾟ  " },
      { id: 12, date: "2026-11-21", amount: 980, entry_side: "income", description: "テストショップ 返金" },
      { id: 13, date: "2026/11/21", amount: 100, entry_side: "expense", description: "" },
      { id: 14, date: "2026-11-22", amount: -5, entry_side: "expense", description: "" },
      { id: 15, date: "2026-11-22", amount: 1.5, entry_side: "expense", description: "" },
      { id: 16, date: "2026-11-23", amount: 300, entry_side: "expense" },
    ],
  };

  it("カードは出金も返金も読む。説明は半角カナもそろえる。形のおかしいものは数えて飛ばす", () => {
    const r = mapWalletTxns(body, "credit_card");
    expect(r.count).toBe(6);
    expect(r.skipped).toBe(3);
    expect(r.lines).toEqual([
      { freeeTxnId: 11, txnDate: "2026-11-20", entrySide: "expense", amount: 12980, description: "テストショップ" },
      { freeeTxnId: 12, txnDate: "2026-11-21", entrySide: "income", amount: 980, description: "テストショップ 返金" },
      { freeeTxnId: 16, txnDate: "2026-11-23", entrySide: "expense", amount: 300, description: "" },
    ]);
  });

  it("銀行の入金は、届いても読まない", () => {
    const r = mapWalletTxns(body, "bank_account");
    expect(r.lines.map((l) => l.freeeTxnId)).toEqual([11, 16]);
    expect(r.skipped).toBe(4);
  });

  it("読む期間は今日からさかのぼる（月をまたいでも）", () => {
    expect(statementWindow("2026-12-08", 60)).toEqual({ startDate: "2026-10-09", endDate: "2026-12-08" });
    expect(statementWindow("2026-03-01", 1)).toEqual({ startDate: "2026-02-28", endDate: "2026-03-01" });
    expect(() => statementWindow("12/08", 1)).toThrow();
  });
});
