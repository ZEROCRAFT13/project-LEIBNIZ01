// 国内の仕入れから freee の取引の下書きを作る（ダミーの仕入れ）
import { describe, expect, it } from "vitest";
import { buildPurchaseDeal, monthEnded, type PurchaseForDeal } from "@/lib/freee/purchase-deal-calc";

const settings = { accountItemId: 101, taxCode: 136, sectionId: 501 };
const base: PurchaseForDeal = {
  id: 1,
  supplier: "テストショップ",
  orderNo: "TS-0001",
  orderedOn: "2026-11-20",
  total: 100_880,
  paidSource: "at_order",
  lines: [
    { description: "1TB SSD", qty: 5, unitPrice: 20_000 },
    { description: "送料", qty: 1, unitPrice: 880 },
  ],
  payments: [],
};

describe("下書きの状態", () => {
  it("発注の月が終わったか", () => {
    expect(monthEnded("2026-11-20", "2026-11-30")).toBe(false);
    expect(monthEnded("2026-11-20", "2026-12-01")).toBe(true);
    expect(monthEnded("2026-12-31", "2027-01-01")).toBe(true);
  });

  it("照合した明細があれば、その口座から支払い済みで登録する。明細行は何を買ったか", () => {
    const d = buildPurchaseDeal(
      { ...base, paidSource: "statement", payments: [{ date: "2026-11-21", walletableType: "credit_card", walletableFreeeId: 22, amount: 100_880 }] },
      7000001,
      settings,
      "2026-11-25",
    );
    expect(d).toEqual({
      state: "ready",
      settled: true,
      amount: 100_880,
      body: {
        company_id: 7000001,
        issue_date: "2026-11-20",
        type: "expense",
        ref_number: "TS-0001",
        details: [
          { account_item_id: 101, tax_code: 136, section_id: 501, amount: 100_000, description: "テストショップ TS-0001：1TB SSD 5×20,000円" },
          { account_item_id: 101, tax_code: 136, section_id: 501, amount: 880, description: "テストショップ TS-0001：送料 1×880円" },
        ],
        payments: [{ date: "2026-11-21", from_walletable_type: "credit_card", from_walletable_id: 22, amount: 100_880 }],
      },
    });
    if (d.state === "ready") expect(d.body.details.reduce((a, x) => a + x.amount, 0)).toBe(d.amount);
  });

  it("照合できていなければ、月の途中は待ち、月が終われば未決済で登録できる", () => {
    expect(buildPurchaseDeal(base, 1, settings, "2026-11-30")).toMatchObject({ state: "waiting" });
    const d = buildPurchaseDeal(base, 1, settings, "2026-12-01");
    expect(d).toMatchObject({ state: "ready", settled: false });
    if (d.state === "ready") expect(d.body.payments).toBeUndefined();
  });

  it("発送ごとの請求で、まだ一部しか照合していなければ支払い済みにしない", () => {
    const d = buildPurchaseDeal(
      { ...base, paidSource: "at_order", payments: [{ date: "2026-11-21", walletableType: "credit_card", walletableFreeeId: 22, amount: 50_000 }] },
      1,
      settings,
      "2026-12-02",
    );
    expect(d).toMatchObject({ state: "ready", settled: false });
  });

  it("値引き・ポイントの行はマイナスの行として送り、明細行の合計は取引の金額と合う", () => {
    const d = buildPurchaseDeal(
      { ...base, total: 100_180, lines: [...base.lines, { description: "値引き", qty: 1, unitPrice: -500 }, { description: "ポイント", qty: 1, unitPrice: -200 }] },
      7000001, settings, "2026-12-01",
    );
    if (d.state !== "ready") throw new Error(d.reason);
    expect(d.body.details.map((x) => x.amount)).toEqual([100_000, 880, -500, -200]);
    expect(d.body.details.reduce((a, x) => a + x.amount, 0)).toBe(d.amount);
    expect(d.body.details[3].description).toContain("ポイント");
  });

  it("科目などを選んでいない・明細と合計が合わないものは要確認", () => {
    expect(buildPurchaseDeal(base, 1, null, "2026-12-01")).toMatchObject({ state: "review", reason: expect.stringContaining("勘定科目") });
    expect(buildPurchaseDeal({ ...base, total: 100_000 }, 1, settings, "2026-12-01")).toMatchObject({
      state: "review",
      reason: expect.stringContaining("合いません"),
    });
  });

  it("説明は250文字まで。注文番号がなければ付けない", () => {
    const d = buildPurchaseDeal(
      { ...base, orderNo: null, total: 1000, lines: [{ description: "あ".repeat(300), qty: 1, unitPrice: 1000 }] },
      1,
      settings,
      "2026-12-01",
    );
    if (d.state !== "ready") throw new Error("ready のはず");
    expect(d.body.ref_number).toBeUndefined();
    expect(d.body.details[0].description).toHaveLength(250);
  });
});
