// Amazon の入金を freee に登録する（テスト用 DB。SP-API と freee はまねる。データはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syncAmazonFinance } from "@/lib/amazon/finance-sync";
import type { FinanceApi, FinanceTransaction, FinancialEventGroup } from "@/lib/amazon/sp-api";
import { getPool, query } from "@/lib/db";
import { saveFreeeConnection } from "@/lib/freee/connection";
import { listAmazonDeals, listRegisteredAmazonDeals, registerAmazonDeal, saveAmazonDealSettings } from "@/lib/freee/purchase-deals";

const config = { clientId: "c", clientSecret: "s", tokenKey: randomBytes(32), appUrl: "https://app.example.jp" };
const COMPANY = 7000004;
let owner: number;
const posted: unknown[] = [];

const fakeFreee = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.pathname === "/public_api/token") return json({ access_token: "AT", refresh_token: `RT-${Math.random()}` });
  if (url.pathname === "/api/1/account_items")
    return json({ account_items: [{ id: 401, name: "売上高" }, { id: 501, name: "支払手数料" }, { id: 502, name: "広告宣伝費" }] });
  if (url.pathname === `/api/1/taxes/companies/${COMPANY}`) return json({ taxes: [{ code: 129, name_ja: "課税売上10%" }, { code: 136, name_ja: "課対仕入10%" }] });
  if (url.pathname === "/api/1/sections") return json({ sections: [{ id: 2, name: "販売" }, { id: 3, name: "マーケティング" }] });
  if (url.pathname === "/api/1/walletables") return json({ walletables: [{ id: 11, type: "bank_account", name: "テスト銀行" }] });
  if (url.pathname === "/api/1/deals" && init?.method === "POST") {
    posted.push(JSON.parse(String(init.body)));
    return json({ deal: { id: 888001 } }, 201);
  }
  return json({}, 404);
}) as unknown as typeof fetch;

const jpy = (n: number) => ({ currencyCode: "JPY", currencyAmount: n });
const sale = (id: string, price: number, fee: number): FinanceTransaction => ({
  transactionId: id,
  transactionType: "Shipment",
  description: "Order Payment",
  transactionStatus: "RELEASED",
  postedDate: "2026-11-05T00:00:00Z",
  totalAmount: jpy(price + fee),
  relatedIdentifiers: [{ relatedIdentifierName: "ORDER_ID", relatedIdentifierValue: `503-0000000-${id}` }],
  items: [{ contexts: [{ contextType: "ProductContext", sku: "ZB-G5070-R7-FBA", quantityShipped: 1 }] }],
  breakdowns: [
    { breakdownType: "Sales", breakdownAmount: jpy(price), breakdowns: [{ breakdownType: "Principal", breakdownAmount: jpy(price) }] },
    { breakdownType: "Expenses", breakdownAmount: jpy(fee), breakdowns: [{ breakdownType: "Commission", breakdownAmount: jpy(fee) }] },
  ],
});
const group: FinancialEventGroup = {
  FinancialEventGroupId: "FREEE-DEAL-GROUP",
  ProcessingStatus: "Closed",
  FundTransferStatus: "Succeeded",
  FinancialEventGroupStart: "2026-10-01T00:00:00Z",
  FinancialEventGroupEnd: "2026-10-15T00:00:00Z",
  FundTransferDate: "2026-10-16T03:00:00Z",
  OriginalTotal: { CurrencyCode: "JPY", CurrencyAmount: 180_000 },
};

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveFreeeConnection(owner, config, { accessToken: "AT0", refreshToken: "RT0", companyId: COMPANY }, COMPANY, "Amazon 記帳テスト事業所");
  const api: FinanceApi = {
    async listSettlementGroups() {
      return [group];
    },
    async listGroupTransactions() {
      return [sale("1001", 100_000, -10_000), sale("1002", 100_000, -10_000)];
    },
  };
  const r = await syncAmazonFinance(api, "manual", new Date("2026-11-01T00:00:00Z"));
  if (!r.ok) throw new Error(r.error);
});
afterAll(async () => {
  await getPool().end();
});

const row = async () => (await listAmazonDeals()).rows.find((r) => r.settlementId === "FREEE-DEAL-GROUP");
const choice = { salesAccount: 401, salesTax: 129, feeAccount: 501, feeTax: 136, adsAccount: 502, sectionSales: 2, sectionMarketing: 3, depositWalletable: 11 };

describe("Amazon の入金を freee に登録する", () => {
  it("科目などを選ぶまで要確認。選べるのは freee の選択肢だけ", async () => {
    expect((await row())?.draft).toMatchObject({ state: "review", reason: expect.stringContaining("勘定科目") });
    expect(await saveAmazonDealSettings(owner, config, { ...choice, depositWalletable: 99 }, fakeFreee)).toMatchObject({ ok: false });
    expect(await saveAmazonDealSettings(owner, config, choice, fakeFreee)).toMatchObject({ ok: true });
  });

  it("締まって検算が合い、入金済みなら、入金先の口座への入金で登録できる", async () => {
    expect((await row())?.draft).toMatchObject({ state: "ready", settled: true, amount: 180_000 });
  });

  it("登録すると番号を残し、一覧から消える。二度と送らない", async () => {
    const r = (await row())!;
    expect(await registerAmazonDeal(owner, config, r.settlementRowId, fakeFreee)).toMatchObject({ ok: true, message: expect.stringContaining("888001") });
    expect(posted[0]).toMatchObject({
      company_id: COMPANY,
      type: "income",
      ref_number: "FREEE-DEAL-GROUP",
      details: [
        { account_item_id: 401, tax_code: 129, section_id: 2, amount: 200_000 },
        { account_item_id: 501, tax_code: 136, section_id: 2, amount: -20_000 },
      ],
      payments: [{ date: "2026-10-16", from_walletable_type: "bank_account", from_walletable_id: 11, amount: 180_000 }],
    });
    expect(await row()).toBeUndefined();
    expect((await listRegisteredAmazonDeals()).find((d) => d.settlementId === "FREEE-DEAL-GROUP")).toMatchObject({ freeeDealId: 888001, settled: true });
    expect(await registerAmazonDeal(owner, config, r.settlementRowId, fakeFreee)).toMatchObject({ ok: false });
    expect(posted).toHaveLength(1);
  });
});
