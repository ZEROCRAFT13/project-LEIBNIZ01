// freee から口座・カードの明細を読む（テスト用 DB。freee はまねる。明細はダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { saveFreeeConnection } from "@/lib/freee/connection";
import { listStatementLines, listWalletables, scheduledStatementSync, setWalletableEnabled, syncFreeeStatements } from "@/lib/freee/statements";

const config = { clientId: "c", clientSecret: "s", tokenKey: randomBytes(32), appUrl: "https://app.example.jp" };
const COMPANY = 7000001;
let owner: number;

type Txn = { id: number; date: string; amount: number; entry_side: string; description: string };
const txns: Record<number, Txn[]> = {
  11: [
    { id: 901, date: "2026-11-20", amount: 33000, entry_side: "expense", description: "フリコミ テストシヨウジ" },
  ],
  22: [
    { id: 801, date: "2026-11-21", amount: 12980, entry_side: "expense", description: "テストショップ" },
    { id: 802, date: "2026-11-25", amount: 980, entry_side: "income", description: "テストショップ 返金" },
  ],
  33: [{ id: 701, date: "2026-11-22", amount: 500, entry_side: "expense", description: "現金" }],
};
let calls: string[] = [];

/** freee をまねる：トークン・口座一覧・明細一覧（walletable_id ごと、limit/offset で区切る） */
const fakeFreee = (async (input: string | URL) => {
  const url = new URL(String(input));
  calls.push(url.pathname + (url.search ? `?${url.searchParams.toString()}` : ""));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.pathname === "/public_api/token") return json({ access_token: "AT", refresh_token: `RT-${calls.length}` });
  if (url.pathname === "/api/1/walletables")
    return json({
      walletables: [
        { id: 11, type: "bank_account", name: "テスト銀行" },
        { id: 22, type: "credit_card", name: "テストカード" },
        { id: 33, type: "wallet", name: "現金" },
      ],
    });
  if (url.pathname === "/api/1/wallet_txns") {
    const list = txns[Number(url.searchParams.get("walletable_id"))] ?? [];
    const side = url.searchParams.get("entry_side");
    const filtered = side ? list.filter((t) => t.entry_side === side) : list;
    const offset = Number(url.searchParams.get("offset"));
    return json({ wallet_txns: filtered.slice(offset, offset + Number(url.searchParams.get("limit"))) });
  }
  return json({}, 404);
}) as unknown as typeof fetch;
const noPause = async () => undefined;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await saveFreeeConnection(owner, config, { accessToken: "AT0", refreshToken: "RT0", companyId: COMPANY }, COMPANY, "テスト事業所");
});
afterAll(async () => {
  await getPool().end();
});

describe("freee から明細を読む", () => {
  it("口座を足し、銀行・カードだけを読む。銀行は出金だけを頼み、仕入先の名前に合うものだけを入れる", async () => {
    calls = [];
    const r = await syncFreeeStatements(config, { kind: "user", userId: owner }, "manual", "2026-12-08", fakeFreee, noPause);
    expect(r).toEqual({
      ok: true,
      summary: { walletables: 3, read: 2, fetched: 3, inserted: 2, updated: 0, skipped: 0, notSupplier: 1, notSupplierAmount: 33000, matched: 0, expenses: 0 },
    });
    expect((await listWalletables()).map((w) => [w.name, w.enabled, w.lines])).toEqual([
      ["テスト銀行", true, 0],
      ["テストカード", true, 2],
      ["現金", false, 0],
    ]);
    const bankCall = calls.find((c) => c.includes("walletable_id=11"))!;
    expect(bankCall).toContain("entry_side=expense");
    expect(bankCall).toContain("start_date=2026-10-09");
    expect(calls.find((c) => c.includes("walletable_id=22"))).not.toContain("entry_side");
    expect(calls.some((c) => c.includes("walletable_id=33"))).toBe(false);
  });

  it("もう一度読んでも二重にならない。freee で変わった明細は上書きする", async () => {
    txns[22][0] = { ...txns[22][0], amount: 13980 };
    const r = await syncFreeeStatements(config, { kind: "user", userId: owner }, "manual", "2026-12-08", fakeFreee, noPause);
    expect(r).toMatchObject({ ok: true, summary: { inserted: 0, updated: 1 } });
    const lines = await listStatementLines(null);
    expect(lines.filter((l) => l.description === "テストショップ")).toMatchObject([{ amount: 13980, entrySide: "expense" }]);
    expect(lines.map((l) => l.txnDate)).toEqual(["2026-11-25", "2026-11-21"]);
    expect(lines.every((l) => l.matchStatus === "unmatched")).toBe(true);
  });

  it("「読む」にした口座は次から読む。口座で絞れる", async () => {
    const cash = (await listWalletables()).find((w) => w.name === "現金")!;
    expect(await setWalletableEnabled(owner, cash.id, true)).toMatchObject({ ok: true });
    await syncFreeeStatements(config, { kind: "user", userId: owner }, "manual", "2026-12-08", fakeFreee, noPause);
    expect(await listStatementLines(cash.id)).toMatchObject([{ amount: 500, account: "現金" }]);
  });

  it("100件を超えると次のページも読む", async () => {
    txns[22] = Array.from({ length: 150 }, (_, i) => ({
      id: 10_000 + i,
      date: "2026-12-01",
      amount: 100 + i,
      entry_side: "expense",
      description: `ダミー ${i}`,
    }));
    calls = [];
    const r = await syncFreeeStatements(config, { kind: "user", userId: owner }, "manual", "2026-12-08", fakeFreee, noPause);
    expect(r).toMatchObject({ ok: true, summary: { inserted: 150 } });
    expect(calls.filter((c) => c.includes("walletable_id=22"))).toHaveLength(2);
  });

  it("毎日の読み込みで失敗したら ToDo を出し、読めたら閉じる", async () => {
    const broken = (async (input: string | URL) =>
      new URL(String(input)).pathname === "/api/1/walletables" ? new Response("{}", { status: 500 }) : fakeFreee(input)) as unknown as typeof fetch;
    expect(await scheduledStatementSync(config, "2026-12-08", broken)).toMatchObject({ ok: false });
    const alarm = async () =>
      (await query<{ status: string }>(`SELECT status FROM core.tasks WHERE source_ref = 'sync:freee-statements' ORDER BY id DESC LIMIT 1`))[0]?.status;
    expect(await alarm()).toBe("todo");
    expect(await scheduledStatementSync(config, "2026-12-08", fakeFreee)).toMatchObject({ ok: true });
    expect(await alarm()).toBe("done");
  });
});
