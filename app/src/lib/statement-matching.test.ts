// 明細と仕入れの照合（テスト用 DB。freee はまねる。明細・仕入れはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { saveFreeeConnection } from "@/lib/freee/connection";
import { listStatementLines, syncFreeeStatements } from "@/lib/freee/statements";
import { parsePurchaseInput } from "@/lib/purchase-calc";
import { createPurchase, getPurchase, listSuppliers } from "@/lib/purchasing";
import {
  addStatementName,
  checkUnmatchedStatements,
  getStatementLine,
  ignoreStatement,
  matchStatement,
  removeStatementName,
  listStatementNames,
  statementCandidates,
  unmatchStatement,
} from "@/lib/statement-matching";

const config = { clientId: "c", clientSecret: "s", tokenKey: randomBytes(32), appUrl: "https://app.example.jp" };
const COMPANY = 7000002;
let owner: number;
let shop: number;
let caseModel: number;

type Txn = { id: number; date: string; amount: number; entry_side: string; description: string };
let bank: Txn[] = [];
let card: Txn[] = [];
const fakeFreee = (async (input: string | URL) => {
  const url = new URL(String(input));
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  if (url.pathname === "/public_api/token") return json({ access_token: "AT", refresh_token: `RT-${Math.random()}` });
  if (url.pathname === "/api/1/walletables")
    return json({ walletables: [{ id: 51, type: "bank_account", name: "照合テスト銀行" }, { id: 52, type: "credit_card", name: "照合テストカード" }] });
  const list = url.searchParams.get("walletable_id") === "51" ? bank : card;
  const side = url.searchParams.get("entry_side");
  return json({ wallet_txns: side ? list.filter((t) => t.entry_side === side) : list });
}) as unknown as typeof fetch;
const sync = () => syncFreeeStatements(config, { kind: "user", userId: owner }, "manual", "2026-12-08", fakeFreee, async () => undefined);
const lineOf = async (desc: string, amount: number) =>
  (await listStatementLines(null)).find((l) => l.description === desc && l.amount === amount)!;

async function buy(orderNo: string, orderedOn: string, unitPrice: number, method = "card") {
  const parsed = parsePurchaseInput(
    {
      supplierId: String(shop),
      orderNo,
      orderedOn,
      paymentMethod: method,
      tax: "",
      lines: [{ partModelId: String(caseModel), description: "", qty: "1", unitPrice: String(unitPrice) }],
    },
    "2026-12-08",
  );
  if (!parsed.ok) throw new Error(parsed.errors.join());
  return createPurchase(owner, parsed.value);
}

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  shop = (await listSuppliers()).find((s) => s.name === "ドスパラ")!.id;
  caseModel = (await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'MT-ATX'"))[0].id;
  await saveFreeeConnection(owner, config, { accessToken: "AT0", refreshToken: "RT0", companyId: COMPANY }, COMPANY, "照合テスト事業所");
});
afterAll(async () => {
  await getPool().end();
});

describe("明細と仕入れの照合", () => {
  let p1: number;
  let p2: number;

  it("仕入先に明細の名前を登録する。そろえて登録し、同じ名前は二重に登録しない", async () => {
    expect(await addStatementName(owner, shop, " ﾄﾞｽﾊﾟﾗ ")).toMatchObject({ ok: true });
    expect(await addStatementName(owner, shop, "ドスパラ")).toMatchObject({ ok: false, message: expect.stringContaining("登録されています") });
    expect(await addStatementName(owner, shop, "x")).toMatchObject({ ok: false });
    expect((await listStatementNames(shop)).map((n) => n.pattern)).toContain("ドスパラ");
  });

  it("名前と額がぴったりの仕入れが1つなら、読み込みのあとに自動で照合し、支払い済み（明細と照合）になる", async () => {
    p1 = await buy("MATCH-1", "2026-11-28", 8980);
    p2 = await buy("MATCH-2", "2026-11-29", 15000, "bank");
    card = [
      { id: 1, date: "2026-11-29", amount: 8980, entry_side: "expense", description: "ﾄﾞｽﾊﾟﾗ ｵﾝﾗｲﾝ" },
      { id: 2, date: "2026-11-30", amount: 1100, entry_side: "expense", description: "ツキガク サービス" },
      { id: 3, date: "2026-12-01", amount: 500, entry_side: "income", description: "ドスパラ 返金" },
    ];
    bank = [
      { id: 9, date: "2026-12-02", amount: 15000, entry_side: "expense", description: "フリコミ ドスパラ" },
      { id: 10, date: "2026-12-02", amount: 40000, entry_side: "expense", description: "フリコミ ガイチユウ タロウ" },
    ];
    const r = await sync();
    expect(r).toMatchObject({ ok: true, summary: { notSupplier: 1, matched: 2 } });
    expect(await getPurchase(p1)).toMatchObject({ paidSource: "statement", paidOn: "2026-11-29" });
    expect(await getPurchase(p2)).toMatchObject({ paidSource: "statement", paidOn: "2026-12-02" });
    // 外注費の振込（個人の名前）は入っていない
    expect((await listStatementLines(null)).some((l) => l.description.includes("タロウ"))).toBe(false);
  });

  it("照合を取り消すと、カード払いは注文日の支払い、振込は未払いに戻る。人が結び直せる", async () => {
    const l1 = await lineOf("ドスパラ オンライン", 8980);
    expect(l1.matchStatus).toBe("matched");
    expect(await unmatchStatement(owner, l1.id)).toMatchObject({ ok: true });
    expect(await getPurchase(p1)).toMatchObject({ paidSource: "at_order", paidOn: "2026-11-28" });
    const l2 = await lineOf("フリコミ ドスパラ", 15000);
    expect(await unmatchStatement(owner, l2.id)).toMatchObject({ ok: true });
    expect(await getPurchase(p2)).toMatchObject({ paidOn: null });

    const found = await statementCandidates((await getStatementLine(l1.id))!);
    expect(found.suppliersKnown).toBe(true);
    expect(found.candidates.map((c) => [c.id, c.exact])).toEqual([[p1, true], [p2, false]]); // ぴったりが先、額の大きい注文は一部の候補
    expect(await matchStatement(owner, l1.id, p1)).toMatchObject({ ok: true, message: expect.stringContaining("支払い済み") });
    expect(await matchStatement(owner, l1.id, p1)).toMatchObject({ ok: false });
    expect(await matchStatement(owner, l2.id, p1)).toMatchObject({ ok: false, message: expect.stringContaining("超えます") });
  });

  it("仕入れでない明細は対象外にできる。返金は仕入れと結ばない。対象外は戻せる", async () => {
    const sub = await lineOf("ツキガク サービス", 1100);
    expect(await ignoreStatement(owner, sub.id)).toMatchObject({ ok: true });
    expect((await getStatementLine(sub.id))!.matchStatus).toBe("ignored");
    expect(await unmatchStatement(owner, sub.id)).toMatchObject({ ok: true });
    const refund = await lineOf("ドスパラ 返金", 500);
    expect(await matchStatement(owner, refund.id, p2)).toMatchObject({ ok: false, message: expect.stringContaining("返金") });
  });

  it("freee で額が変わった明細は照合をやり直す", async () => {
    card[0] = { ...card[0], amount: 8990 };
    await sync();
    const l = await lineOf("ドスパラ オンライン", 8990);
    expect(l.matchStatus).toBe("unmatched");
    expect(await getPurchase(p1)).toMatchObject({ paidSource: "at_order" });
  });

  it("読んでから3日以上未照合の出金があれば ToDo を1つ出し、なくなれば閉じる", async () => {
    const alarm = async () =>
      (await query<{ status: string }>(`SELECT status FROM core.tasks WHERE source_ref = 'statements:unmatched' ORDER BY id DESC LIMIT 1`))[0]?.status;
    expect(await checkUnmatchedStatements()).toBe(0); // 読んだばかり
    await query(`UPDATE core.statement_lines SET fetched_at = now() - interval '4 days'`);
    expect(await checkUnmatchedStatements()).toBeGreaterThan(0);
    expect(await alarm()).toBe("todo");
    await query(
      `UPDATE core.statement_lines SET match_status = 'ignored', matched_by = 'user', matched_at = now() WHERE match_status = 'unmatched'`,
    );
    expect(await checkUnmatchedStatements()).toBe(0);
    expect(await alarm()).toBe("done");
  });

  it("名前を消せる", async () => {
    const [n] = await listStatementNames(shop);
    expect(await removeStatementName(owner, n.id)).toMatchObject({ ok: true });
    expect(await removeStatementName(owner, n.id)).toMatchObject({ ok: false });
  });
});
