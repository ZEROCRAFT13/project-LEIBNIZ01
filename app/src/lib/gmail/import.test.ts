// Gmail の注文確認メールから仕入れの下書きを作る（テスト用 DB。Google と Gmail はまねる。メールはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { disconnectGmail, getGmailAccess, getGmailConnection, saveGmailConnection } from "@/lib/gmail/connection";
import { importPurchaseMails, lastScheduledRead, listGmailLog, listNotOrderSenders, listShopMailCounts } from "@/lib/gmail/import";
import { dosparaMail, sofmapOrderMail } from "@/test/mail-fixtures";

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
  if (url.pathname.endsWith("/18c0000000000034/attachments/BODY-1_x")) return json({ data: b64(sofmapOrderMail({ orderNo: "000009034" })) });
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

  it("前の読み方で「注文ではない」「読めない」としたメールは、新しい読み方で一度だけ読み直す。AI が注文ではないとしたものは読まない", async () => {
    const plain = (id: string, text: string, headers: { name: string; value: string }[] = []) => ({ id, internalDate: "1764900000000", payload: { mimeType: "text/plain", headers, body: { data: b64(text) } } });
    const order = "ご注文ありがとうございます。ご注文番号 A-100 合計 1,000円 数量 1";
    const own = "'ショップ' via サポート <support@zerobit.example>"; // Google グループを通って書き換わった From
    mails["18c0000000000011"] = plain("18c0000000000011", sofmapOrderMail({ orderNo: "000009011" }));
    mails["18c0000000000012"] = plain("18c0000000000012", order, [{ name: "From", value: own }, { name: "X-Original-From", value: "ショップ <order@parts.example>" }]);
    mails["18c0000000000013"] = plain("18c0000000000013", dosparaMail({ orderNo: "EC0000009013" }));
    mails["18c0000000000014"] = plain("18c0000000000014", order, [{ name: "From", value: "購入者 <abc@marketplace.amazon.co.jp>" }]);
    await withActor({ kind: "system" }, (c) =>
      c.query(
        `INSERT INTO core.gmail_messages (message_id, connection_id, result, detail, ai_read_at)
         SELECT v.id, g.id, v.result, '前の読み方', v.ai::timestamptz FROM core.gmail_connections g,
           (VALUES ('18c0000000000011', 'not_order', NULL), ('18c0000000000012', 'error', NULL), ('18c0000000000013', 'error', '2026-12-10'), ('18c0000000000014', 'not_order', NULL)) AS v(id, result, ai)
          WHERE g.status = 'active'`,
      ),
    );
    const r = await importPurchaseMails(config, { kind: "system" }, "manual", 60, fakeGoogle);
    expect(r).toMatchObject({ ok: true, summary: { read: 3, reread: 3, drafts: 1, notOrder: 1, errors: 1 } });
    const rows = await query<{ id: string; result: string; shop: string | null; reader: number }>(
      `SELECT message_id AS id, result, shop, reader FROM core.gmail_messages WHERE message_id LIKE '18c000000000001%' ORDER BY 1`,
    );
    expect(rows).toEqual([
      { id: "18c0000000000011", result: "draft", shop: null, reader: 3 },
      { id: "18c0000000000012", result: "error", shop: "?parts.example", reader: 3 }, // AI に読ませる
      { id: "18c0000000000013", result: "error", shop: null, reader: 1 },
      { id: "18c0000000000014", result: "not_order", shop: null, reader: 3 }, // 購入者のメールは AI に回さない
    ]);
    expect(await query(`SELECT 1 FROM core.suppliers WHERE name = 'ソフマップ'`)).toHaveLength(1);
    const jobs = await query(`SELECT 1 FROM core.ai_jobs j JOIN core.gmail_messages m ON m.id = j.subject_id WHERE j.kind = 'read_order_mail' AND m.message_id LIKE '18c000000000001%'`);
    expect(jobs).toHaveLength(1);
    expect(await importPurchaseMails(config, { kind: "system" }, "manual", 60, fakeGoogle)).toMatchObject({ ok: true, summary: { read: 0 } });
  });

  it("ショップごとに、結果の件数を数える（注文らしくないメールは数えない）", async () => {
    await withActor({ kind: "system" }, async (c) => {
      await c.query(`UPDATE core.gmail_messages SET received_at = now() WHERE message_id LIKE '18c0000000%'`);
      await c.query(
        `INSERT INTO core.gmail_messages (message_id, connection_id, received_at, result, shop, reader)
         SELECT '18c0000000000021', id, now(), 'error', 'コジマネット', 2 FROM core.gmail_connections WHERE status = 'active'`,
      );
    });
    const by = new Map((await listShopMailCounts()).map((s) => [s.shop, s]));
    expect(by.get("ドスパラ")).toMatchObject({ open: 1, duplicate: 1 });
    expect(by.get("ソフマップ")).toMatchObject({ open: 1 });
    expect(by.get("parts.example")).toMatchObject({ waiting: 1, unreadable: 0 });
    expect(by.get("コジマ")).toMatchObject({ waiting: 0, unreadable: 1 });
  });

  it("text/plain が注文らしくなければ HTML を読む。注文ではないメールは、送り主のドメインだけを数える", async () => {
    const now = String(Date.now());
    mails["18c0000000000031"] = {
      id: "18c0000000000031",
      internalDate: now,
      payload: {
        mimeType: "multipart/alternative",
        parts: [
          { mimeType: "text/plain", body: { data: b64("このメールは HTML で見てください。") } },
          // 中身は UTF-8 なのに、ISO-2022-JP と書いてある
          { mimeType: "text/html", headers: [{ name: "Content-Type", value: "text/html; charset=ISO-2022-JP" }], body: { data: b64(sofmapOrderMail({ orderNo: "000009031" }).replace(/\n/g, "<br>")) } },
        ],
      },
    };
    const news = (id: string, from: string) => ({ id, internalDate: now, payload: { mimeType: "text/plain", headers: [{ name: "From", value: from }], body: { data: b64("今週のおすすめ") } } });
    mails["18c0000000000032"] = news("18c0000000000032", "お店 <news@shop.example>");
    mails["18c0000000000033"] = news("18c0000000000033", "山田 <taro@gmail.com>");
    // 大きいメールは、本文が別になっている
    mails["18c0000000000034"] = { id: "18c0000000000034", internalDate: now, payload: { mimeType: "text/plain", body: { attachmentId: "BODY-1_x", size: 9 } } };
    mails["18c0000000000035"] = { id: "18c0000000000035", internalDate: now, payload: { mimeType: "image/png", filename: "a.png", headers: [{ name: "From", value: "fax@shop.example" }], body: { attachmentId: "z" } } };
    const r = await importPurchaseMails(config, { kind: "system" }, "scheduled", 60, fakeGoogle);
    expect(r).toMatchObject({ ok: true, summary: { drafts: 2, notOrder: 3 } });
    expect(await query(`SELECT 1 FROM core.purchase_drafts WHERE supplier_order_no IN ('000009031', '000009034')`)).toHaveLength(2);
    const senders = await listNotOrderSenders();
    expect(senders).toContainEqual({ sender: "shop.example", n: 2, empty: 1 });
    expect(JSON.stringify(senders)).not.toMatch(/gmail\.com|taro|news@/); // 個人のアドレスは出さない
    expect(await lastScheduledRead()).toMatchObject({ listed: Object.keys(mails).length, remaining: 0 });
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
