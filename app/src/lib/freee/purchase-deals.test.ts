// 国内の仕入れを freee に登録する（テスト用 DB。freee はまねる。仕入れはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { saveFreeeConnection } from "@/lib/freee/connection";
import { listPurchaseDeals, listRegisteredDeals, registerPurchaseDeal, resolveUnknownDeal, saveDealSettings } from "@/lib/freee/purchase-deals";
import { parsePurchaseInput } from "@/lib/purchase-calc";
import { createPurchase, listSuppliers } from "@/lib/purchasing";

const config = { clientId: "c", clientSecret: "s", tokenKey: randomBytes(32), appUrl: "https://app.example.jp" };
const COMPANY = 7000003;
let owner: number;
let purchaseId: number;

let posted: unknown[] = [];
let dealReply: { status: number; body: unknown } | "network" = { status: 201, body: { deal: { id: 555001 } } };
const fakeFreee = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.pathname === "/public_api/token") return json({ access_token: "AT", refresh_token: `RT-${Math.random()}` });
  if (url.pathname === "/api/1/account_items") return json({ account_items: [{ id: 101, name: "仕入高" }, { id: 102, name: "消耗品費" }] });
  if (url.pathname === `/api/1/taxes/companies/${COMPANY}`)
    return json({ taxes: [{ code: 136, name_ja: "課対仕入10%", available: true }, { code: 999, name_ja: "使わない", available: false }] });
  if (url.pathname === "/api/1/sections") return json({ sections: [{ id: 501, name: "製造" }, { id: 502, name: "販売" }, { id: 503, name: "マーケティング" }] });
  if (url.pathname === "/api/1/walletables") return json({ walletables: [{ id: 11, type: "bank_account", name: "テスト銀行" }, { id: 22, type: "credit_card", name: "テストカード" }] });
  if (url.pathname === "/api/1/deals" && init?.method === "POST") {
    posted.push(JSON.parse(String(init.body)));
    if (dealReply === "network") throw new Error("reset");
    return json(dealReply.body, dealReply.status);
  }
  return json({}, 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveFreeeConnection(owner, config, { accessToken: "AT0", refreshToken: "RT0", companyId: COMPANY }, COMPANY, "記帳テスト事業所");
  const shop = (await listSuppliers()).find((s) => s.name === "ドスパラ")!.id;
  const model = (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'NV4-1TB'"))[0].id;
  const parsed = parsePurchaseInput(
    {
      supplierId: String(shop),
      orderNo: "DEAL-1",
      orderedOn: "2026-10-03",
      paymentMethod: "bank",
      tax: "",
      lines: [
        { partModelId: String(model), description: "", qty: "5", unitPrice: "20000" },
        { partModelId: null, description: "送料", qty: "1", unitPrice: "880" },
      ],
    },
    "2026-12-08",
  );
  if (!parsed.ok) throw new Error(parsed.errors.join());
  purchaseId = await createPurchase(owner, parsed.value);
});
afterAll(async () => {
  await getPool().end();
});

const row = async () => (await listPurchaseDeals("2026-12-08")).rows.find((r) => r.purchaseId === purchaseId);

describe("freee への記帳", () => {
  it("科目などを選ぶまでは要確認。選べるのは freee の選択肢だけ", async () => {
    expect((await row())?.draft).toMatchObject({ state: "review" });
    expect(await saveDealSettings(owner, config, { accountItem: 101, taxCode: 999, section: 501 }, fakeFreee)).toMatchObject({ ok: false });
    expect(await saveDealSettings(owner, config, { accountItem: 101, taxCode: 136, section: 501 }, fakeFreee)).toMatchObject({ ok: true });
    expect((await listPurchaseDeals("2026-12-08")).settings?.purchase_tax_code).toEqual({ value: 136, label: "課対仕入10%" });
  });

  it("照合できないまま月が終わった仕入れは未決済で登録できる。明細行は何を買ったか", async () => {
    const r = await row();
    expect(r?.draft).toMatchObject({ state: "ready", settled: false, amount: 100_880 });
  });

  it("freee が 400 を返したら記録を残さず、直してやり直せる", async () => {
    dealReply = { status: 400, body: { errors: [{ messages: ["税区分が不正です"] }] } };
    expect(await registerPurchaseDeal(owner, config, purchaseId, "2026-12-08", fakeFreee)).toMatchObject({
      ok: false,
      message: expect.stringContaining("税区分が不正です"),
    });
    expect((await row())?.pending).toBeNull();
  });

  it("通信が切れたら「分からない」にして、片づけるまで送らない", async () => {
    dealReply = "network";
    posted = [];
    expect(await registerPurchaseDeal(owner, config, purchaseId, "2026-12-08", fakeFreee)).toMatchObject({ ok: false, message: expect.stringContaining("確かめて") });
    expect((await row())?.pending).toMatchObject({ status: "unknown" });
    expect(await registerPurchaseDeal(owner, config, purchaseId, "2026-12-08", fakeFreee)).toMatchObject({ ok: false });
    expect(posted).toHaveLength(1); // 2回目は送っていない
    const pending = (await row())!.pending!;
    await query(`UPDATE core.freee_deals SET created_at = now() - interval '5 minutes' WHERE id = $1`, [pending.id]);
    expect(await resolveUnknownDeal(owner, pending.id, null)).toMatchObject({ ok: true });
  });

  it("登録すると番号を残し、一覧から消える。同じ仕入れは二度と送らない", async () => {
    dealReply = { status: 201, body: { deal: { id: 555001 } } };
    posted = [];
    expect(await registerPurchaseDeal(owner, config, purchaseId, "2026-12-08", fakeFreee)).toMatchObject({ ok: true, message: expect.stringContaining("555001") });
    expect(posted[0]).toMatchObject({
      company_id: COMPANY,
      issue_date: "2026-10-03",
      type: "expense",
      ref_number: "DEAL-1",
      details: [
        { account_item_id: 101, tax_code: 136, section_id: 501, amount: 100_000 },
        { account_item_id: 101, tax_code: 136, section_id: 501, amount: 880, description: "ドスパラ DEAL-1：送料 1×880円" },
      ],
    });
    expect(await row()).toBeUndefined();
    expect((await listRegisteredDeals()).find((d) => d.purchaseId === purchaseId)).toMatchObject({ freeeDealId: 555001, settled: false, amount: 100_880 });
    expect(await registerPurchaseDeal(owner, config, purchaseId, "2026-12-08", fakeFreee)).toMatchObject({ ok: false });
    expect(posted).toHaveLength(1);
  });
});
