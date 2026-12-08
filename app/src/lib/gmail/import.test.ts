// Gmail の注文確認メールから仕入れの下書きを作る（テスト用 DB。Google と Gmail はまねる。メールはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { disconnectGmail, getGmailAccess, getGmailConnection, saveGmailConnection } from "@/lib/gmail/connection";
import { importPurchaseMails, listGmailLog } from "@/lib/gmail/import";
import { dosparaMail } from "@/test/mail-fixtures";

const config = gmailConfigFromEnv({
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "cs",
  GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"),
  AUTH_ALLOWED_DOMAIN: "zerobit.example",
})!;
let owner: number;

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const mails: Record<string, unknown> = {
  "18c0000000000001": { id: "18c0000000000001", internalDate: "1764900000000", payload: { mimeType: "text/plain", body: { data: b64(dosparaMail({ orderNo: "EC0000009001" })) } } },
  "18c0000000000002": { id: "18c0000000000002", internalDate: "1764900000000", payload: { mimeType: "text/html", body: { data: b64("<p>メールマガジン 今週のおすすめ</p>") } } },
  "18c0000000000003": { id: "18c0000000000003", internalDate: "1764900000000", payload: { mimeType: "text/plain", body: { data: b64(dosparaMail({ orderNo: "EC0000009001" })) } } }, // 同じ注文の再送
};
let calls: string[] = [];
let failMessage = "";
const fakeGoogle = (async (input: string | URL) => {
  const url = new URL(String(input));
  calls.push(url.pathname);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
  if (url.pathname.endsWith("/messages")) return json({ messages: Object.keys(mails).map((id) => ({ id, threadId: id })) });
  const id = url.pathname.split("/").pop()!;
  if (id === failMessage) return json({}, 500);
  return json(mails[id] ?? {}, mails[id] ? 200 : 404);
}) as unknown as typeof fetch;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("Gmail から仕入れの下書き", () => {
  it("つなぐとトークンを暗号化して保存する（そのまま入っていない）", async () => {
    await saveGmailConnection(owner, config, "1//RT-dummy", "Shiire@zerobit.example");
    expect(await getGmailConnection()).toMatchObject({ email: "shiire@zerobit.example", status: "active" });
    const [t] = await query<{ enc: string }>(`SELECT refresh_token_enc AS enc FROM auth.gmail_tokens`);
    expect(t.enc).not.toContain("RT-dummy");
  });

  it("注文確認メールは下書きに、ほかのメールは「注文のメールではない」、同じ注文は「もうある」。本文は残さない", async () => {
    failMessage = "18c0000000000003";
    const r = await importPurchaseMails(config, { kind: "system" }, "scheduled", 3, fakeGoogle);
    expect(r).toEqual({ ok: true, summary: { listed: 3, read: 2, drafts: 1, shipping: 0, notOrder: 1, duplicate: 0, errors: 1 } });
    failMessage = "";
    const r2 = await importPurchaseMails(config, { kind: "system" }, "scheduled", 3, fakeGoogle);
    expect(r2).toEqual({ ok: true, summary: { listed: 3, read: 1, drafts: 0, shipping: 0, notOrder: 0, duplicate: 1, errors: 0 } }); // 読んだものは読まない
    const log = (await listGmailLog()).filter((l) => l.messageId in mails);
    expect(log.map((l) => l.result).sort()).toEqual(["draft", "duplicate", "not_order"]);
    expect(JSON.stringify(log)).not.toContain("メールマガジン");
    const [d] = await query<{ source: string; source_ref: string; created_by: number | null }>(
      `SELECT source, source_ref, created_by FROM core.purchase_drafts WHERE supplier_order_no = 'EC0000009001'`,
    );
    expect(d).toEqual({ source: "email", source_ref: "gmail:18c0000000000001", created_by: null });
  });

  it("下書きができたら、確かめる ToDo（工場長）を出す", async () => {
    const [t] = await query<{ status: string; role_code: string }>(
      `SELECT status, role_code FROM core.tasks WHERE source_ref = 'purchase-drafts:open' ORDER BY id DESC LIMIT 1`,
    );
    expect(t).toEqual({ status: "todo", role_code: "factory_manager" });
  });

  it("あて先を決めていれば、Gmail にそのあて先のメールだけを頼む", async () => {
    let asked = "";
    const spy = (async (input: string | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/messages")) asked = url.searchParams.get("q") ?? "";
      return fakeGoogle(input);
    }) as unknown as typeof fetch;
    await importPurchaseMails({ ...config, toAddress: "support@zerobit.example" }, { kind: "system" }, "manual", 3, spy);
    expect(asked).toContain("to:support@zerobit.example");
  });

  it("会社のアドレスでない・決めたアドレスでない接続は使わない", async () => {
    const only = { ...config, allowedAddress: "other@zerobit.example" };
    calls = [];
    expect(await getGmailAccess(only, { kind: "system" }, fakeGoogle)).toMatchObject({ ok: false, needsReauth: true });
    expect(calls).toEqual([]);
  });

  it("Google に断られたら（invalid_grant）つなぎ直しが要る。毎回の読み込みなら ToDo（代表）", async () => {
    const denied = (async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })) as unknown as typeof fetch;
    expect(await importPurchaseMails(config, { kind: "system" }, "scheduled", 3, denied)).toMatchObject({ ok: false, needsReauth: true });
    expect((await getGmailConnection())?.status).toBe("needs_reauth");
    const [t] = await query<{ status: string }>(`SELECT status FROM core.tasks WHERE source_ref = 'sync:gmail' ORDER BY id DESC LIMIT 1`);
    expect(t.status).toBe("todo");
    expect(await disconnectGmail(owner)).toBe(true);
    expect(await query(`SELECT 1 FROM auth.gmail_tokens`)).toHaveLength(0);
  });
});
