// Amazon の入金と取引の取り込み（まねた SP-API と、テスト用 DB）
import { afterAll, describe, expect, it } from "vitest";
import { syncAmazonFinance, getFinanceSyncHealth } from "@/lib/amazon/finance-sync";
import type { FinanceApi, FinanceTransaction, FinancialEventGroup } from "@/lib/amazon/sp-api";
import { listOtherLabels, listSettlements, listTransactionKinds } from "@/lib/amazon-finance";
import { getPool, query } from "@/lib/db";

afterAll(async () => {
  await getPool().end();
});

const jpy = (n: number) => ({ currencyCode: "JPY", currencyAmount: n });
const jpy0 = (n: number) => ({ CurrencyCode: "JPY", CurrencyAmount: n });
const now = new Date("2026-11-28T00:00:00Z");

const closed: FinancialEventGroup = {
  FinancialEventGroupId: "FIN-TEST-CLOSED",
  ProcessingStatus: "Closed",
  FundTransferStatus: "Succeeded",
  FinancialEventGroupStart: "2026-11-01T00:00:00Z",
  FinancialEventGroupEnd: "2026-11-15T00:00:00Z",
  FundTransferDate: "2026-11-16T03:00:00Z",
  OriginalTotal: jpy0(150_000),
};
const open: FinancialEventGroup = {
  FinancialEventGroupId: "FIN-TEST-OPEN",
  ProcessingStatus: "Open",
  FinancialEventGroupStart: "2026-11-15T00:00:00Z",
  OriginalTotal: jpy0(40_000),
};

const sale = (id: string, orderNo: string, price: number, fee: number): FinanceTransaction => ({
  transactionId: id,
  transactionType: "Shipment",
  description: "Order Payment",
  transactionStatus: "RELEASED",
  postedDate: "2026-11-05T00:00:00Z",
  totalAmount: jpy(price + fee),
  relatedIdentifiers: [{ relatedIdentifierName: "ORDER_ID", relatedIdentifierValue: orderNo }],
  items: [{ contexts: [{ contextType: "ProductContext", sku: "ZB-G5070-R7-FBA", quantityShipped: 1 }] }],
  breakdowns: [
    { breakdownType: "Sales", breakdownAmount: jpy(price), breakdowns: [{ breakdownType: "Principal", breakdownAmount: jpy(price) }] },
    { breakdownType: "Expenses", breakdownAmount: jpy(fee), breakdowns: [{ breakdownType: "Commission", breakdownAmount: jpy(fee) }] },
  ],
});

function fakeApi(groups: FinancialEventGroup[], txs: Record<string, FinanceTransaction[]>) {
  const calls: string[] = [];
  const api: FinanceApi = {
    async listSettlementGroups() {
      return groups;
    },
    async listGroupTransactions(groupId) {
      calls.push(groupId);
      return txs[groupId] ?? [];
    },
  };
  return { api, calls };
}

describe("入金と取引を取り込む（テスト用 DB）", () => {
  it("締まった入金は取引ごと取り込み終え、締め前は毎回取り直す。検算が合う", async () => {
    const first = fakeApi([closed, open], {
      "FIN-TEST-CLOSED": [
        sale("T-1", "503-0000000-0001001", 160_000, -16_000),
        sale("T-2", "503-0000000-0001002", 7_000, -1_000),
      ],
      "FIN-TEST-OPEN": [
        { transactionId: "ADS-1", transactionType: "ProductAdsPayment", postedDate: "2026-11-20T00:00:00Z", totalAmount: jpy(-5_000) },
        { transactionId: "ODD-1", transactionType: "Adjustment", postedDate: "2026-11-20T00:00:00Z", totalAmount: jpy(1_234) },
      ],
    });
    const r = await syncAmazonFinance(first.api, "manual", now);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.summary).toMatchObject({ groups: 2, refreshed: 2, completed: 1, transactions: 4, skippedTransactions: 0 });

    const rows = await listSettlements(50);
    const c = rows.find((x) => x.settlementId === "FIN-TEST-CLOSED")!;
    expect(c).toMatchObject({ status: "Closed", complete: true, depositDate: "2026-11-16", total: 150_000, transactions: 2, diff: 0 });
    expect(c.totals).toMatchObject({ sales: 167_000, amazon_fees: -17_000 });
    const o = rows.find((x) => x.settlementId === "FIN-TEST-OPEN")!;
    expect(o).toMatchObject({ status: "Open", complete: false, periodEnd: null, diff: null });
    expect(o.totals).toMatchObject({ ads: -5_000, other: 1_234 });
    expect((await listOtherLabels(new Date("2026-11-01T00:00:00Z"))).map((x) => x.label)).toContain("（内訳なし）Adjustment");
    expect((await listTransactionKinds([c.id])).map(({ type, description, status, count, amount }) => ({ type, description, status, count, amount }))).toEqual([
      { type: "Shipment", description: "Order Payment", status: "RELEASED", count: 2, amount: 150_000 },
    ]);

    // 2回目：締まった入金は取り直さない。締め前は入れ替わる（消えた取引は消える）
    const second = fakeApi([closed, { ...open, OriginalTotal: jpy0(60_000) }], {
      "FIN-TEST-OPEN": [sale("T-3", "503-0000000-0001003", 66_000, -6_000)],
    });
    const r2 = await syncAmazonFinance(second.api, "incremental", now);
    expect(r2.ok && r2.summary).toMatchObject({ refreshed: 1, completed: 0, transactions: 1 });
    expect(second.calls).toEqual(["FIN-TEST-OPEN"]);
    const o2 = (await listSettlements(50)).find((x) => x.settlementId === "FIN-TEST-OPEN")!;
    expect(o2).toMatchObject({ total: 60_000, transactions: 1 });
    expect(o2.totals).toMatchObject({ sales: 66_000, amazon_fees: -6_000, ads: 0, other: 0 });

    // 取引の記録には、注文番号・SKU・台数・金額だけ
    const [t] = await query<{ order_no: string; seller_sku: string; quantity: number; total_amount: number }>(
      `SELECT order_no, seller_sku, quantity, total_amount FROM core.amazon_transactions WHERE transaction_key = 'T-1'`,
    );
    expect(t).toEqual({ order_no: "503-0000000-0001001", seller_sku: "ZB-G5070-R7-FBA", quantity: 1, total_amount: 144_000 });
  });

  it("支払い保留の元の取引は数えず、保留が解けたときの取引だけで検算が合う", async () => {
    const g: FinancialEventGroup = { ...closed, FinancialEventGroupId: "FIN-TEST-DEFERRED", OriginalTotal: jpy0(99_000) };
    const released = sale("D-REL", "503-0000000-0003001", 110_000, -11_000);
    const original = { ...sale("D-ORIG", "503-0000000-0003001", 110_000, -11_000), transactionStatus: "DEFERRED_RELEASED" };
    const stillHeld = { ...sale("D-HELD", "503-0000000-0003002", 50_000, -5_000), transactionStatus: "DEFERRED" };
    const r = await syncAmazonFinance(fakeApi([g], { "FIN-TEST-DEFERRED": [original, released, stillHeld] }).api, "manual", now);
    expect(r.ok && r.summary).toMatchObject({ transactions: 1, deferred: 2, completed: 1, skippedTransactions: 0 });
    const row = (await listSettlements(50)).find((x) => x.settlementId === "FIN-TEST-DEFERRED")!;
    expect(row).toMatchObject({ transactions: 1, diff: 0, complete: true });
    expect(row.totals).toMatchObject({ sales: 110_000, amazon_fees: -11_000 });
  });

  it("読めない取引がある締まった入金は、取り込み終えたことにせず、次の回に取り直す", async () => {
    const g: FinancialEventGroup = { ...closed, FinancialEventGroupId: "FIN-TEST-PARTIAL", OriginalTotal: jpy0(9_000) };
    const bad = { ...sale("P-2", "503-0000000-0002002", 1, 0), totalAmount: { currencyCode: "USD", currencyAmount: 1 } };
    const a = fakeApi([g], { "FIN-TEST-PARTIAL": [sale("P-1", "503-0000000-0002001", 10_000, -1_000), bad] });
    const r = await syncAmazonFinance(a.api, "manual", now);
    expect(r.ok && r.summary).toMatchObject({ completed: 0, skippedTransactions: 1 });
    const row = (await listSettlements(50)).find((x) => x.settlementId === "FIN-TEST-PARTIAL")!;
    expect(row).toMatchObject({ complete: false, diff: 0 });

    const b = fakeApi([g], { "FIN-TEST-PARTIAL": [sale("P-1", "503-0000000-0002001", 10_000, -1_000)] });
    const r2 = await syncAmazonFinance(b.api, "manual", now);
    expect(r2.ok && r2.summary).toMatchObject({ completed: 1, skippedTransactions: 0 });
    expect(b.calls).toEqual(["FIN-TEST-PARTIAL"]);
  });

  it("失敗したら ToDo を作り、次に成功したら閉じる。取り込みの様子が分かる", async () => {
    const failing: FinanceApi = {
      async listSettlementGroups() {
        throw new Error("Amazon への問い合わせに失敗しました（403 Unauthorized）。");
      },
      async listGroupTransactions() {
        return [];
      },
    };
    const r = await syncAmazonFinance(failing, "incremental", now);
    expect(r).toMatchObject({ ok: false, error: "Amazon への問い合わせに失敗しました（403 Unauthorized）。" });
    const open1 = await query<{ id: number; role_code: string }>(
      `SELECT id, role_code FROM core.tasks WHERE source_kind = 'system' AND source_ref = 'sync:amazon_finance' AND status = 'todo'`,
    );
    expect(open1).toHaveLength(1);
    expect(open1[0].role_code).toBe("ceo");
    const h = await getFinanceSyncHealth(true);
    expect(h.lastError).toContain("403");

    const ok = await syncAmazonFinance(fakeApi([], {}).api, "incremental", now);
    expect(ok.ok).toBe(true);
    const open2 = await query(`SELECT id FROM core.tasks WHERE source_ref = 'sync:amazon_finance' AND status = 'todo'`);
    expect(open2).toHaveLength(0);
    expect((await getFinanceSyncHealth(true)).lastError).toBeNull();
  });
});
