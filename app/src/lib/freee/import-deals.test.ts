// 前払いと輸入の買い付けを freee に登録する（テスト用 DB。freee はまねる。データはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { saveFreeeConnection } from "@/lib/freee/connection";
import { listImportDeals, listRegisteredImportDeals, registerImportDeal, saveDealSettings, saveImportDealSettings } from "@/lib/freee/purchase-deals";
import { addImportCost, addPrepayment, confirmImportCost, createImportPurchase } from "@/lib/imports";

const config = { clientId: "c", clientSecret: "s", tokenKey: randomBytes(32), appUrl: "https://app.example.jp" };
const COMPANY = 7000005;
let owner: number;
let agent: number;
let purchaseId: number;
const posted: { path: string; body: Record<string, unknown> }[] = [];

const fakeFreee = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.pathname === "/public_api/token") return json({ access_token: "AT", refresh_token: `RT-${Math.random()}` });
  if (url.pathname === "/api/1/account_items") return json({ account_items: [{ id: 101, name: "仕入高" }, { id: 190, name: "仮払消費税" }] });
  if (url.pathname === `/api/1/taxes/companies/${COMPANY}`)
    return json({ taxes: [{ code: 2, name_ja: "対象外" }, { code: 136, name_ja: "課対仕入10%" }, { code: 140, name_ja: "輸入仕入" }] });
  if (url.pathname === "/api/1/sections") return json({ sections: [{ id: 501, name: "製造" }] });
  if (url.pathname === "/api/1/walletables")
    return json({ walletables: [{ id: 11, type: "bank_account", name: "テスト銀行" }, { id: 77, type: "wallet", name: "テスト輸入代行 前払い" }] });
  if (init?.method === "POST" && (url.pathname === "/api/1/transfers" || url.pathname === "/api/1/deals")) {
    posted.push({ path: url.pathname, body: JSON.parse(String(init.body)) });
    return json(url.pathname === "/api/1/transfers" ? { transfer: { id: 4001 } } : { deal: { id: 4002 } }, 201);
  }
  return json({}, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveFreeeConnection(owner, config, { accessToken: "AT0", refreshToken: "RT0", companyId: COMPANY }, COMPANY, "輸入記帳テスト事業所");
  agent = (await query<{ id: number }>(`INSERT INTO core.suppliers (name, kind) VALUES ('記帳テスト輸入代行', 'import_agent') RETURNING id`))[0].id;
  const model = (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'MT-ATX'"))[0].id;
  expect(await addPrepayment(owner, { supplierId: String(agent), paidOn: "2026-11-01", amount: "500000", note: "" }, "2026-12-08")).toMatchObject({ ok: true });
  const r = await createImportPurchase(owner, { supplierId: agent, orderNo: "YW-DEAL-1", orderedOn: "2026-11-05", lines: [{ partModelId: model, qty: 10, unitPrice: 3000 }] });
  if (!r.ok) throw new Error(r.message);
  purchaseId = r.id;
  await addImportCost(owner, purchaseId, "intl_shipping", "6000", "");
  await addImportCost(owner, purchaseId, "import_vat", "3600", "");
});
afterAll(async () => {
  await getPool().end();
});

const rows = async () => (await listImportDeals()).rows.filter((r) => (r.kind === "import" ? r.id === purchaseId : r.title.startsWith("記帳テスト輸入代行")));

describe("前払いと輸入の記帳", () => {
  it("設定を選ぶまで要確認、原価の確定前は待ち", async () => {
    const [pre, imp] = await rows();
    expect(pre).toMatchObject({ kind: "prepayment", draft: { state: "review" } });
    expect(imp).toMatchObject({ kind: "import", draft: { state: "waiting" } });
    expect(await saveDealSettings(owner, config, { accountItem: 101, taxCode: 136, section: 501 }, fakeFreee)).toMatchObject({ ok: true });
    expect(
      await saveImportDealSettings(owner, config, { goodsAccount: 101, goodsTax: 2, vatAccount: 190, vatTax: 140, prepaidWallet: 11, fromBank: 11 }, fakeFreee),
    ).toMatchObject({ ok: false }); // 前払いの口座に銀行口座は選べない
    expect(
      await saveImportDealSettings(owner, config, { goodsAccount: 101, goodsTax: 2, vatAccount: 190, vatTax: 140, prepaidWallet: 77, fromBank: 11 }, fakeFreee),
    ).toMatchObject({ ok: true });
  });

  it("前払いは口座振替として登録する", async () => {
    const [pre] = await rows();
    expect(await registerImportDeal(owner, config, "prepayment", pre.id, fakeFreee)).toMatchObject({ ok: true, message: expect.stringContaining("振替 4001") });
    expect(posted[0]).toEqual({
      path: "/api/1/transfers",
      body: {
        company_id: COMPANY,
        date: "2026-11-01",
        from_walletable_type: "bank_account",
        from_walletable_id: 11,
        to_walletables: [{ type: "wallet", id: 77, amount: 500_000, description: "記帳テスト輸入代行 への前払い" }],
      },
    });
  });

  it("原価を確定したら、前払いの口座から払った支出として登録する", async () => {
    expect(await confirmImportCost(owner, purchaseId)).toMatchObject({ ok: true });
    const imp = (await rows()).find((r) => r.kind === "import")!;
    expect(imp.draft).toMatchObject({ state: "ready", amount: 39_600 });
    expect(await registerImportDeal(owner, config, "import", purchaseId, fakeFreee)).toMatchObject({ ok: true, message: expect.stringContaining("取引 4002") });
    expect(posted[1]).toMatchObject({
      path: "/api/1/deals",
      body: {
        type: "expense",
        issue_date: "2026-11-05",
        details: [
          { account_item_id: 101, tax_code: 2, section_id: 501, amount: 30_000 },
          { account_item_id: 101, tax_code: 2, section_id: 501, amount: 6_000 },
          { account_item_id: 190, tax_code: 140, section_id: 501, amount: 3_600 },
        ],
        payments: [{ date: "2026-11-05", from_walletable_type: "wallet", from_walletable_id: 77, amount: 39_600 }],
      },
    });
    expect(await rows()).toEqual([]);
    expect((await listRegisteredImportDeals()).map((d) => d.kind).sort()).toEqual(["deal", "transfer"]);
  });

  it("freee に登録した前払いは変えられない", async () => {
    await expect(query(`UPDATE core.agent_prepayments SET amount = 1 WHERE supplier_id = $1`, [agent])).rejects.toThrow("変えられません");
  });
});
