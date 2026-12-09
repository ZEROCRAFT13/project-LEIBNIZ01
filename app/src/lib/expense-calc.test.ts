// 経費の区分のルールと、銀行の出金をどれだけ残すか（DB を使わない。摘要は作り物）
import { describe, expect, it } from "vitest";
import { autoExpenseCategory, expenseRuleFor, isDebitDescription, keepBankLine, merchantPart, type ExpenseRule } from "@/lib/expense-calc";

const names = [{ supplierId: 1, pattern: "AMAZON" }];
const rules: ExpenseRule[] = [
  { id: 1, pattern: "GOOGLE", categoryId: 10, categoryName: "通信費" },
  { id: 2, pattern: "GOOGLE*ADS", categoryId: 90, categoryName: "広告宣伝費（Amazon 以外）" },
  { id: 3, pattern: "口振NTT", categoryId: 11, categoryName: "通信費" },
];

describe("デビットの出金", () => {
  it("「デビット」で始まる摘要（全角・半角カナでも）をデビットとみる", () => {
    expect(isDebitDescription("デビット１ ７４４９８８　ＧＯＯＧＬＥ＊Ｗ")).toBe(true);
    expect(isDebitDescription("ﾃﾞﾋﾞｯﾄ 123456 ﾄﾞｽﾊﾟﾗ")).toBe(true);
    expect(isDebitDescription("VISAデビット 123456 SHOP")).toBe(true);
    expect(isDebitDescription("振込１ ミホン　タロウ")).toBe(false);
    expect(isDebitDescription("口振 デビット会社")).toBe(false);
  });

  it("ルールの名前の候補は、「デビット1 番号」を取ったお店の名前", () => {
    expect(merchantPart("デビット１ ７４４９８８　ＧＯＯＧＬＥ＊Ｗ")).toBe("GOOGLE*W");
    expect(merchantPart("口振 NTTファイナンス")).toBe("口振 NTTファイナンス");
  });
});

describe("経費のルール", () => {
  it("摘要に含まれるルールのうち、長い（細かい）名前を使う", () => {
    expect(expenseRuleFor("デビット1 000001 GOOGLE*W", rules)?.categoryId).toBe(10);
    expect(expenseRuleFor("デビット1 000002 GOOGLE*ADS1234", rules)?.categoryId).toBe(90);
    expect(expenseRuleFor("デビット1 000003 SHOP", rules)).toBeNull();
  });

  it("仕入先の名前が入っている明細には、ルールで区分を付けない（仕入れの支払いの見込み）", () => {
    expect(autoExpenseCategory("デビット1 000004 AMAZON GOOGLE", names, rules)).toBeNull();
    expect(autoExpenseCategory("デビット1 000005 GOOGLE*W", names, rules)).toBe(10);
  });
});

describe("銀行の出金をどれだけ残すか", () => {
  it("仕入先・デビット・ルールに当たったものは残す。それ以外の振込（相手の名前が入る）・引き落としは残さない", () => {
    expect(keepBankLine("デビット1 000006 AMAZON.CO.JP", names, rules)).toBe(true);
    expect(keepBankLine("デビット1 000007 SHOP", names, rules)).toBe(true);
    expect(keepBankLine("口振 NTT ファイナンス", names, rules)).toBe(true);
    expect(keepBankLine("振込1 ミホン タロウ", names, rules)).toBe(false);
    expect(keepBankLine("口振 デンキ", names, rules)).toBe(false);
  });
});
