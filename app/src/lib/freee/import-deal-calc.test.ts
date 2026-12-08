// 前払いと輸入の買い付けから freee に送る中身（ダミー）
import { describe, expect, it } from "vitest";
import { buildImportDeal, buildPrepaymentTransfer, type ImportForDeal } from "@/lib/freee/import-deal-calc";

const s = { goodsAccount: 101, goodsTax: 2, vatAccount: 190, vatTax: 140, section: 501, prepaidWallet: 77, fromBank: 11 };

describe("前払い", () => {
  it("銀行口座から前払いの口座への振替", () => {
    expect(buildPrepaymentTransfer({ id: 1, agent: "テスト輸入代行", paidOn: "2026-11-01", amount: 1_000_000, note: "1回目" }, 7, s)).toEqual({
      state: "ready",
      settled: true,
      amount: 1_000_000,
      body: {
        company_id: 7,
        date: "2026-11-01",
        from_walletable_type: "bank_account",
        from_walletable_id: 11,
        to_walletables: [{ type: "wallet", id: 77, amount: 1_000_000, description: "テスト輸入代行 への前払い（1回目）" }],
      },
    });
    expect(buildPrepaymentTransfer({ id: 1, agent: "A", paidOn: "2026-11-01", amount: 1, note: null }, 7, null)).toMatchObject({ state: "review" });
  });
});

describe("輸入の買い付け", () => {
  const p: ImportForDeal = {
    id: 1,
    agent: "テスト輸入代行",
    orderNo: "YW-1",
    orderedOn: "2026-11-05",
    total: 627_000,
    confirmed: true,
    lines: [
      { description: "ケース", qty: 100, unitPrice: 3000, costKind: null },
      { description: "ファン", qty: 500, unitPrice: 200, costKind: null },
      { description: "国際送料（INV-1）", qty: 1, unitPrice: 150_000, costKind: "intl_shipping" },
      { description: "代行手数料", qty: 1, unitPrice: 20_000, costKind: "agent_fee" },
      { description: "輸入消費税", qty: 1, unitPrice: 57_000, costKind: "import_vat" },
    ],
  };

  it("原価を確定したら、前払いの口座から払った支出。輸入消費税は別の科目・税区分", () => {
    const d = buildImportDeal(p, 7, s);
    if (d.state !== "ready") throw new Error("ready のはず");
    expect(d.body.details.map((x) => [x.account_item_id, x.tax_code, x.amount])).toEqual([
      [101, 2, 300_000],
      [101, 2, 100_000],
      [101, 2, 150_000],
      [101, 2, 20_000],
      [190, 140, 57_000],
    ]);
    expect(d.body.details[0].description).toBe("テスト輸入代行 YW-1：ケース 100×3,000円");
    expect(d.body.details[2].description).toBe("テスト輸入代行 YW-1：国際送料（INV-1）");
    expect(d.body.payments).toEqual([{ date: "2026-11-05", from_walletable_type: "wallet", from_walletable_id: 77, amount: 627_000 }]);
    expect(d.body.details.reduce((a, x) => a + x.amount, 0)).toBe(627_000);
    expect(d.body).toMatchObject({ type: "expense", issue_date: "2026-11-05", ref_number: "YW-1" });
  });

  it("確定前は待ち、設定がない・合計が合わないものは要確認", () => {
    expect(buildImportDeal({ ...p, confirmed: false }, 7, s)).toMatchObject({ state: "waiting" });
    expect(buildImportDeal(p, 7, null)).toMatchObject({ state: "review" });
    expect(buildImportDeal({ ...p, total: 1 }, 7, s)).toMatchObject({ state: "review", reason: expect.stringContaining("合いません") });
  });
});
