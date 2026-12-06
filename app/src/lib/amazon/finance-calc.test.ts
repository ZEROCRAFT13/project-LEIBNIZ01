// Amazon の入金と取引を DB に入れる形にする計算（DB を使わない）。金額はすべて円の整数で足す（ルール5・10）
import { describe, expect, it } from "vitest";
import {
  classifyLine,
  countsInPayout,
  emptyTotals,
  mapGroup,
  mapTransaction,
  settlementDiff,
  totalsByCategory,
  yenOf,
} from "@/lib/amazon/finance-calc";
import type { FinanceTransaction } from "@/lib/amazon/sp-api";

const jpy = (n: number) => ({ currencyCode: "JPY", currencyAmount: n });

describe("円にする", () => {
  it("円の整数だけを受け取る。1円未満・円でない・数でないものは null", () => {
    expect(yenOf(jpy(1980))).toBe(1980);
    expect(yenOf(jpy(-302.0))).toBe(-302);
    expect(yenOf(jpy(-0))).toBe(0);
    expect(yenOf({ CurrencyCode: "JPY", CurrencyAmount: 45000 })).toBe(45000); // v0 の形
    expect(yenOf(jpy(12.5))).toBeNull();
    expect(yenOf({ currencyCode: "USD", currencyAmount: 10 })).toBeNull();
    expect(yenOf({ currencyCode: "JPY" })).toBeNull();
    expect(yenOf(undefined)).toBeNull();
  });
});

describe("区分を決める", () => {
  it.each([
    ["Sales / Product Charges / Principal", "Shipment", "Order Payment", "sales"],
    ["Sales / ProductCharges / OurPriceTax", "Shipment", "Order Payment", "tax"],
    ["Sales / ShippingCharge", "Shipment", "Order Payment", "sales"],
    ["Sales / Promotion / PromotionMetaDataDefinitionValue", "Shipment", "", "promotion"],
    ["Expenses / AmazonFees / Commission", "Shipment", "", "amazon_fees"],
    ["Expenses / FBA fees / FBAPerUnitFulfillmentFee", "Shipment", "", "fba_fees"],
    ["Expenses / ShippingChargeback", "Shipment", "", "fba_fees"],
    ["Expenses / AmazonFees / CommissionTax", "Shipment", "", "tax"],
    ["Refunds / ProductCharges / Principal", "Refund", "Refund Order", "refund"],
    ["Expenses / AmazonFees / RefundCommission", "Refund", "Refund Order", "amazon_fees"],
    ["（内訳なし）ProductAdsPayment", "ProductAdsPayment", "", "ads"],
    ["（内訳なし）ServiceFee / Cost of Advertising", "ServiceFee", "Cost of Advertising", "ads"],
    ["（内訳なし）Transfer", "Transfer", "", "transfer"],
    ["Something / Unknown", "Adjustment", "", "other"],
  ])("%s（%s）→ %s", (label, type, description, want) => {
    expect(classifyLine(label, type, description)).toBe(want);
  });
});

describe("取引を読む", () => {
  const shipment: FinanceTransaction = {
    transactionId: "TX-001",
    transactionType: "Shipment",
    transactionStatus: "RELEASED",
    description: "Order Payment",
    postedDate: "2026-11-20T03:00:00Z",
    totalAmount: jpy(158_200),
    relatedIdentifiers: [
      { relatedIdentifierName: "ORDER_ID", relatedIdentifierValue: "503-1234567-7654321" },
      { relatedIdentifierName: "FINANCIAL_EVENT_GROUP_ID", relatedIdentifierValue: "G1" },
    ],
    items: [{ contexts: [{ contextType: "ProductContext", sku: "ZB-G5070-R7-FBA", quantityShipped: 1 }] }],
    breakdowns: [
      {
        breakdownType: "Sales",
        breakdownAmount: jpy(180_000),
        breakdowns: [
          {
            breakdownType: "ProductCharges",
            breakdownAmount: jpy(180_000),
            breakdowns: [
              { breakdownType: "Principal", breakdownAmount: jpy(163_637) },
              { breakdownType: "Tax", breakdownAmount: jpy(16_363) },
            ],
          },
        ],
      },
      {
        breakdownType: "Expenses",
        breakdownAmount: jpy(-21_800),
        breakdowns: [
          { breakdownType: "AmazonFees", breakdownAmount: jpy(-14_400), breakdowns: [{ breakdownType: "Commission", breakdownAmount: jpy(-14_400) }] },
          { breakdownType: "FBA fees", breakdownAmount: jpy(-7_400) }, // 子なし＝そのまま1行
          { breakdownType: "Zero", breakdownAmount: jpy(0) }, // 0円の行は残さない
        ],
      },
    ],
  };

  it("内訳の葉を1行ずつにし、区分を付ける。合計は取引の金額と同じ", () => {
    const r = mapTransaction(shipment, 0);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.tx).toMatchObject({
      key: "TX-001",
      type: "Shipment",
      status: "RELEASED",
      orderNo: "503-1234567-7654321",
      sellerSku: "ZB-G5070-R7-FBA",
      quantity: 1,
      total: 158_200,
      unexplained: 0,
    });
    expect(r.tx.lines).toEqual([
      { label: "Sales / ProductCharges / Principal", category: "sales", amount: 163_637 },
      { label: "Sales / ProductCharges / Tax", category: "tax", amount: 16_363 },
      { label: "Expenses / AmazonFees / Commission", category: "amazon_fees", amount: -14_400 },
      { label: "Expenses / FBA fees", category: "fba_fees", amount: -7_400 },
    ]);
    expect(r.tx.lines.reduce((a, l) => a + l.amount, 0)).toBe(r.tx.total);
    expect(totalsByCategory(r.tx.lines)).toMatchObject({ sales: 163_637, tax: 16_363, amazon_fees: -14_400, fba_fees: -7_400, other: 0 });
  });

  it("子の合計が親と合わなければ残りを親の名前で足し、取引の金額にも足りなければ「（内訳なし）」で埋める", () => {
    const r = mapTransaction(
      {
        transactionId: "TX-002",
        transactionType: "Shipment",
        postedDate: "2026-11-20T03:00:00Z",
        totalAmount: jpy(1_000),
        breakdowns: [
          {
            breakdownType: "Expenses",
            breakdownAmount: jpy(-500),
            breakdowns: [{ breakdownType: "Commission", breakdownAmount: jpy(-300) }],
          },
        ],
      },
      0,
    );
    expect(r.ok && r.tx.lines).toEqual([
      { label: "Expenses / Commission", category: "amazon_fees", amount: -300 },
      { label: "Expenses（内訳の残り）", category: "other", amount: -200 },
      { label: "（内訳なし）Shipment", category: "other", amount: 1_500 },
    ]);
    expect(r.ok && r.tx.unexplained).toBe(1_500);
  });

  it("内訳がない取引（広告費の支払いなど）は、金額をまるごと1行にする", () => {
    const r = mapTransaction(
      { transactionId: "ADS-1", transactionType: "ProductAdsPayment", postedDate: "2026-11-21T00:00:00Z", totalAmount: jpy(-12_345) },
      0,
    );
    expect(r.ok && r.tx.lines).toEqual([{ label: "（内訳なし）ProductAdsPayment", category: "ads", amount: -12_345 }]);
    expect(r.ok && r.tx.quantity).toBeNull();
    expect(r.ok && r.tx.orderNo).toBeNull();
  });

  it("取引の ID がなければ、中身と順番から鍵を作る。注文番号の形でないものは残さない", () => {
    const r = mapTransaction(
      {
        transactionType: "Adjustment",
        postedDate: "2026-11-21T00:00:00Z",
        totalAmount: jpy(100),
        relatedIdentifiers: [{ relatedIdentifierName: "ORDER_ID", relatedIdentifierValue: "not-an-order" }],
      },
      7,
    );
    expect(r.ok && r.tx.key).toBe("Adjustment|2026-11-21T00:00:00.000Z|100|not-an-order|#7");
    expect(r.ok && r.tx.orderNo).toBeNull();
  });

  it("円でない・日時がない・内訳の金額が読めない取引は読まない", () => {
    expect(mapTransaction({ ...shipment, totalAmount: { currencyCode: "USD", currencyAmount: 1 } }, 0)).toEqual({ ok: false, reason: "金額が円で読めない" });
    expect(mapTransaction({ ...shipment, postedDate: undefined }, 0)).toEqual({ ok: false, reason: "日時が読めない" });
    expect(
      mapTransaction({ ...shipment, breakdowns: [{ breakdownType: "Sales", breakdownAmount: { currencyCode: "JPY", currencyAmount: 0.5 } }] }, 0),
    ).toEqual({ ok: false, reason: "内訳の金額が円で読めない" });
  });
});

describe("入金に入る取引か", () => {
  it("支払い保留の元の取引（DEFERRED・DEFERRED_RELEASED）は数えない。保留が解けたときの取引と通常の取引は数える", () => {
    expect(countsInPayout({ transactionStatus: "RELEASED" })).toBe(true);
    expect(countsInPayout({})).toBe(true);
    expect(countsInPayout({ transactionStatus: "DEFERRED" })).toBe(false);
    expect(countsInPayout({ transactionStatus: "DEFERRED_RELEASED" })).toBe(false);
    expect(countsInPayout({ transactionStatus: "deferred_released" })).toBe(false);
  });
});

describe("入金のまとまりを読む", () => {
  it("締め前は終わりと入金日がない。締まったら入金日を日本の日付にする", () => {
    expect(
      mapGroup({
        FinancialEventGroupId: "G-open",
        ProcessingStatus: "Open",
        FinancialEventGroupStart: "2026-11-15T00:00:00Z",
        OriginalTotal: { CurrencyCode: "JPY", CurrencyAmount: 52_000 },
      }),
    ).toMatchObject({ groupId: "G-open", status: "Open", periodEnd: null, depositDate: null, total: 52_000 });
    expect(
      mapGroup({
        FinancialEventGroupId: "G-closed",
        ProcessingStatus: "Closed",
        FundTransferStatus: "Succeeded",
        FinancialEventGroupStart: "2026-11-01T00:00:00Z",
        FinancialEventGroupEnd: "2026-11-15T00:00:00Z",
        FundTransferDate: "2026-11-16T16:00:00Z",
        OriginalTotal: { CurrencyCode: "JPY", CurrencyAmount: 310_400 },
        BeginningBalance: { CurrencyCode: "JPY", CurrencyAmount: 0 },
      }),
    ).toMatchObject({ status: "Closed", depositDate: "2026-11-17", total: 310_400, beginningBalance: 0, fundTransferStatus: "Succeeded" });
  });

  it("終わりの日時がないのに締めと言うものは締め前として扱う。ID・始まり・円でないものは読まない", () => {
    expect(mapGroup({ FinancialEventGroupId: "G", ProcessingStatus: "Closed", FinancialEventGroupStart: "2026-11-01T00:00:00Z" })?.status).toBe("Open");
    expect(mapGroup({ FinancialEventGroupId: "bad id!", FinancialEventGroupStart: "2026-11-01T00:00:00Z" })).toBeNull();
    expect(mapGroup({ FinancialEventGroupId: "G" })).toBeNull();
    expect(
      mapGroup({ FinancialEventGroupId: "G", FinancialEventGroupStart: "2026-11-01T00:00:00Z", OriginalTotal: { CurrencyCode: "USD", CurrencyAmount: 1 } }),
    ).toBeNull();
  });
});

describe("検算", () => {
  it("締まった入金だけ、入金額 − 取引の合計（振込・振替は除く）を出す", () => {
    const totals = { ...emptyTotals(), sales: 300_000, tax: 30_000, amazon_fees: -24_000, fba_fees: -9_600, transfer: -999 };
    expect(settlementDiff({ status: "Closed", total: 296_400 }, totals)).toBe(0);
    expect(settlementDiff({ status: "Closed", total: 296_500 }, totals)).toBe(100);
    expect(settlementDiff({ status: "Open", total: 1 }, totals)).toBeNull();
  });

  it("前回からの繰越は入金額に入っている（前回がマイナスなら、その分が差し引かれて入金される）", () => {
    const totals = { ...emptyTotals(), sales: 1_712, ads: -114 };
    expect(settlementDiff({ status: "Closed", total: -114, beginningBalance: -1_712 }, totals)).toBe(0);
    expect(settlementDiff({ status: "Closed", total: -114, beginningBalance: null }, totals)).toBe(-1_712);
  });
});
