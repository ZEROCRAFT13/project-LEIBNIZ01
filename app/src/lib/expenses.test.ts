// 経費の区分とルール（テスト用 DB。freee はまねる。明細はダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import {
  addManualExpense,
  expenseItems,
  listMonthExpenses,
  removeManualExpense,
  setExpenseCategoryTaxable,
  addExpenseCategory,
  addExpenseRule,
  classifyStatement,
  listExpenseCategories,
  removeExpenseRule,
  renameExpenseCategory,
  setExpenseCategoryActive,
} from "@/lib/expenses";
import { saveFreeeConnection } from "@/lib/freee/connection";
import { listStatementLines, syncFreeeStatements } from "@/lib/freee/statements";
import { addStatementName, getStatementLine, unmatchStatement } from "@/lib/statement-matching";
import { listSuppliers } from "@/lib/purchasing";
import { businessMonth } from "@/lib/sales-summary-calc";

const config = { clientId: "c", clientSecret: "s", tokenKey: randomBytes(32), appUrl: "https://app.example.jp" };
const COMPANY = 7000041;
let owner: number;

type Txn = { id: number; date: string; amount: number; entry_side: string; description: string };
const bank: Txn[] = [
  { id: 1, date: "2026-12-01", amount: 1360, entry_side: "expense", description: "デビット１ ０００００１　ＧＯＯＧＬＥ＊Ｗ" },
  { id: 2, date: "2026-12-02", amount: 2200, entry_side: "expense", description: "デビット１ ０００００２　ＣＡＦＥ　ＥＸＡＭＰＬＥ" },
  { id: 3, date: "2026-12-03", amount: 50000, entry_side: "expense", description: "振込１ ミホン　タロウ" },
  { id: 4, date: "2026-12-04", amount: 4400, entry_side: "expense", description: "口振 ケイタイ　サンプル" },
  { id: 5, date: "2026-12-05", amount: 7771, entry_side: "expense", description: "デビット１ ０００００５　ＤＯＳＰＡＲＡ　ＥＸ" },
];
const fakeFreee = (async (input: string | URL) => {
  const url = new URL(String(input));
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  if (url.pathname === "/public_api/token") return json({ access_token: "AT", refresh_token: `RT-${Math.random()}` });
  if (url.pathname === "/api/1/walletables") return json({ walletables: [{ id: 4101, type: "bank_account", name: "経費テスト銀行" }] });
  return json({ wallet_txns: bank });
}) as unknown as typeof fetch;
const sync = () => syncFreeeStatements(config, { kind: "user", userId: owner }, "manual", "2026-12-08", fakeFreee, async () => undefined);
const mine = async () => (await listStatementLines(null)).filter((l) => l.account === "経費テスト銀行");
const categoryId = async (name: string) => (await listExpenseCategories()).find((c) => c.name === name)!.id;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const dospara = (await listSuppliers()).find((s) => s.name === "ドスパラ")!.id;
  await addStatementName(owner, dospara, "DOSPARA EX");
  await saveFreeeConnection(owner, config, { accessToken: "AT0", refreshToken: "RT0", companyId: COMPANY }, COMPANY, "経費テスト事業所");
});
afterAll(async () => {
  await getPool().end();
});

describe("経費の区分とルール", () => {
  it("区分は足せて、名前を変えられる。同じ名前は作れない", async () => {
    expect(await addExpenseCategory(owner, "  会議費 ")).toMatchObject({ ok: true });
    expect(await addExpenseCategory(owner, "会議費")).toMatchObject({ ok: false });
    const id = await categoryId("会議費");
    expect(await renameExpenseCategory(owner, id, "会議・打合せ")).toMatchObject({ ok: true });
    expect(await renameExpenseCategory(owner, id, "雑費")).toMatchObject({ ok: false });
  });

  it("銀行の出金は、デビット・仕入先・ルールに当たるものだけ残す。個人への振込（名前が入る）は残さず、件数と合計だけ出す", async () => {
    expect(await addExpenseRule(owner, "口振 ケイタイ", await categoryId("通信費"))).toMatchObject({ ok: true });
    const r = await sync();
    expect(r).toMatchObject({ ok: true, summary: { inserted: 4, notSupplier: 1, notSupplierAmount: 50000, expenses: 1 } });
    const lines = await mine();
    expect(lines.map((l) => l.description).some((d) => d.includes("タロウ"))).toBe(false);
    expect(lines.find((l) => l.amount === 4400)).toMatchObject({ matchStatus: "expense" });
    expect(lines.find((l) => l.amount === 1360)).toMatchObject({ matchStatus: "unmatched" });
  });

  it("ルールを足すと、まだ区分のない明細に付く。仕入先の名前が入った明細には付けない", async () => {
    const tsushin = await categoryId("通信費");
    expect(await addExpenseRule(owner, "ｇｏｏｇｌｅ＊ｗ", tsushin)).toMatchObject({ ok: true, message: expect.stringContaining("1件に付けました") });
    expect(await addExpenseRule(owner, "GOOGLE*W", tsushin)).toMatchObject({ ok: false });
    expect(await addExpenseRule(owner, "DOSPARA EX", tsushin)).toMatchObject({ ok: false, message: expect.stringContaining("仕入先") });
    expect(await addExpenseRule(owner, "EX", await categoryId("雑費"))).toMatchObject({ ok: true });
    const lines = await mine();
    const google = lines.find((l) => l.amount === 1360)!;
    expect(google.matchStatus).toBe("expense");
    expect((await getStatementLine(google.id))?.expenseCategory).toBe("通信費");
    // 「EX」は CAFE EXAMPLE にも DOSPARA EX にも含まれるが、ドスパラ（仕入先）の明細には付けない
    expect(lines.find((l) => l.amount === 2200)?.matchStatus).toBe("expense");
    expect(lines.find((l) => l.amount === 7771)?.matchStatus).toBe("unmatched");
  });

  it("人が区分を付けられ、未照合に戻せる。戻すと区分も外れる", async () => {
    const dospara = (await mine()).find((l) => l.amount === 7771)!;
    expect(await classifyStatement(owner, dospara.id, await categoryId("消耗品費"))).toMatchObject({ ok: true });
    expect(await classifyStatement(owner, dospara.id, await categoryId("雑費"))).toMatchObject({ ok: false });
    expect(await unmatchStatement(owner, dospara.id)).toMatchObject({ ok: true });
    expect(await getStatementLine(dospara.id)).toMatchObject({ matchStatus: "unmatched", expenseCategory: null });
  });

  it("ルールに使っている区分は「使わない」にできない。ルールを消せばできる。使わない区分は付けられない", async () => {
    const zappi = await categoryId("雑費");
    expect(await setExpenseCategoryActive(owner, zappi, false)).toMatchObject({ ok: false });
    const [rule] = await query<{ id: number }>(`SELECT id FROM core.expense_rules WHERE pattern = 'EX'`);
    expect(await removeExpenseRule(owner, rule.id)).toMatchObject({ ok: true });
    expect(await setExpenseCategoryActive(owner, zappi, false)).toMatchObject({ ok: true });
    const dospara = (await mine()).find((l) => l.amount === 7771)!;
    expect(await classifyStatement(owner, dospara.id, zappi)).toMatchObject({ ok: false });
    expect(await setExpenseCategoryActive(owner, zappi, true)).toMatchObject({ ok: true });
  });

  it("手入力の経費を入れられる。先の日付・0円・使わない区分は入れられない。消せる", async () => {
    const gaichu = await categoryId("外注費");
    expect(await addManualExpense(owner, { spentOn: "2026-12-05", categoryId: String(gaichu), amount: "５０,０００円", memo: "外注A" }, "2026-12-08")).toMatchObject({
      ok: true,
      message: "外注費 50,000円を入れました。",
    });
    expect(await addManualExpense(owner, { spentOn: "2026-12-09", categoryId: String(gaichu), amount: "1", memo: "" }, "2026-12-08")).toMatchObject({ ok: false });
    expect(await addManualExpense(owner, { spentOn: "2026-12-05", categoryId: String(gaichu), amount: "0", memo: "" }, "2026-12-08")).toMatchObject({ ok: false });
    expect(await addManualExpense(owner, { spentOn: "2026-12-05", categoryId: "", amount: "100", memo: "" }, "2026-12-08")).toMatchObject({ ok: false });
    const tmp = await addManualExpense(owner, { spentOn: "2026-12-06", categoryId: String(gaichu), amount: "100", memo: "まちがい" }, "2026-12-08");
    expect(tmp.ok).toBe(true);
    const wrong = (await listMonthExpenses("2026-12")).find((e) => e.kind === "manual" && e.text === "まちがい")!;
    expect(await removeManualExpense(owner, wrong.id)).toMatchObject({ ok: true });
  });

  it("月の経費は、明細に付けた区分と手入力を合わせる。外注費を「消費税を含まない」にすると払った額のまま数える", async () => {
    expect(await setExpenseCategoryTaxable(owner, await categoryId("外注費"), false)).toMatchObject({ ok: true });
    const entries = (await listMonthExpenses("2026-12")).filter((e) => e.kind === "manual" || e.text.includes("000001") || e.text.includes("ケイタイ") || e.text.includes("CAFE"));
    expect(entries.map((e) => [e.kind, e.category, e.amount])).toEqual(
      expect.arrayContaining([
        ["manual", "外注費", 50000],
        ["statement", "通信費", 1360],
        ["statement", "通信費", 4400],
      ]),
    );
    const items = (await expenseItems(["2026-12"])).filter((i) => ["通信費", "外注費"].includes(i.category));
    const b = businessMonth({ month: "2026-12", contribution: 100000 }, items);
    // 通信費 1,360 → 1,236、4,400 → 4,000。外注費 50,000（税を含まない）
    expect(b.expenses).toEqual([
      { categoryId: await categoryId("通信費"), category: "通信費", amount: 5236, paid: 5760 },
      { categoryId: await categoryId("外注費"), category: "外注費", amount: 50000, paid: 50000 },
    ]);
    expect(b.businessProfit).toBe(100000 - 55236);
  });
});

