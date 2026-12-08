// Amazon の入金のまとまりから freee の取引の下書きを作る（ダミーのまとまり）
import { describe, expect, it } from "vitest";
import { emptyTotals } from "@/lib/amazon/finance-calc";
import { buildAmazonDeal, settlementNet, type SettlementForDeal } from "@/lib/freee/amazon-deal-calc";

const settings = {
  salesAccount: 401,
  salesTax: 129,
  feeAccount: 501,
  feeTax: 136,
  adsAccount: 502,
  sectionSales: 2,
  sectionMarketing: 3,
  depositWalletable: 11,
};
const totals = { ...emptyTotals(), sales: 300_000, tax: 0, promotion: -5_000, refund: -20_000, amazon_fees: -30_000, fba_fees: -15_000, ads: -10_000, transfer: -220_000 };
const base: SettlementForDeal = {
  id: 1,
  settlementId: "12345678901",
  periodStart: new Date("2026-10-20T00:00:00Z"),
  periodEnd: new Date("2026-11-03T15:30:00Z"), // 日本時間では 11/4
  depositDate: "2026-11-06",
  total: 220_000,
  status: "Closed",
  fundTransferStatus: "Succeeded",
  beginningBalance: 0,
  complete: true,
  totals,
  diff: 0,
};

describe("Amazon の入金の下書き", () => {
  it("取引の合計は振込・振替を入れない", () => {
    expect(settlementNet(totals)).toBe(220_000);
  });

  it("繰越がなく入金済みなら、入金先の口座への入金で登録する。費用はマイナスの行、広告費はマーケティング", () => {
    const d = buildAmazonDeal(base, 7000001, settings);
    expect(d).toMatchObject({ state: "ready", settled: true, amount: 220_000, note: null });
    if (d.state !== "ready") throw new Error("ready のはず");
    expect(d.body).toMatchObject({ type: "income", issue_date: "2026-11-04", ref_number: "12345678901" });
    expect(d.body.details.map((x) => [x.account_item_id, x.section_id, x.amount])).toEqual([
      [401, 2, 300_000],
      [401, 2, -5_000],
      [401, 2, -20_000],
      [501, 2, -30_000],
      [501, 2, -15_000],
      [502, 3, -10_000],
    ]);
    expect(d.body.details.reduce((a, x) => a + x.amount, 0)).toBe(d.amount);
    expect(d.body.payments).toEqual([{ date: "2026-11-06", from_walletable_type: "bank_account", from_walletable_id: 11, amount: 220_000 }]);
  });

  it("繰越があれば未決済（消し込みは freee で）。入金前・口座を選んでいないときも未決済", () => {
    expect(buildAmazonDeal({ ...base, beginningBalance: -3_000, total: 217_000 }, 1, settings)).toMatchObject({
      state: "ready",
      settled: false,
      note: expect.stringContaining("繰越"),
    });
    expect(buildAmazonDeal({ ...base, fundTransferStatus: "Processing" }, 1, settings)).toMatchObject({ settled: false, note: expect.stringContaining("入金") });
    expect(buildAmazonDeal(base, 1, { ...settings, depositWalletable: null })).toMatchObject({ settled: false, note: expect.stringContaining("口座") });
  });

  it("締め前は待ち。検算が合わない・その他がある・設定がない・合計がマイナスは要確認", () => {
    expect(buildAmazonDeal({ ...base, status: "Open", diff: null }, 1, settings)).toMatchObject({ state: "waiting" });
    expect(buildAmazonDeal({ ...base, complete: false }, 1, settings)).toMatchObject({ state: "waiting" });
    expect(buildAmazonDeal({ ...base, diff: 12 }, 1, settings)).toMatchObject({ state: "review", reason: expect.stringContaining("検算") });
    expect(buildAmazonDeal({ ...base, totals: { ...totals, other: -300 } }, 1, settings)).toMatchObject({ state: "review", reason: expect.stringContaining("その他") });
    expect(buildAmazonDeal(base, 1, null)).toMatchObject({ state: "review", reason: expect.stringContaining("勘定科目") });
    expect(buildAmazonDeal({ ...base, totals: { ...emptyTotals(), amazon_fees: -500 } }, 1, settings)).toMatchObject({ state: "review" });
  });

  it("0円の区分は行にしない。消費税の区分は売上の行に足す", () => {
    const d = buildAmazonDeal({ ...base, total: 110_000, totals: { ...emptyTotals(), sales: 100_000, tax: 10_000 } }, 1, settings);
    if (d.state !== "ready") throw new Error("ready のはず");
    expect(d.body.details).toEqual([
      { account_item_id: 401, tax_code: 129, section_id: 2, amount: 110_000, description: "Amazon 入金 12345678901：売上（商品代金・送料、税込）" },
    ]);
  });
});
