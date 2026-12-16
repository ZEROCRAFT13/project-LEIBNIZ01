// 受信箱：Gmail から問い合わせを取り込む（テスト用 DB。Google と Gmail はまねる。お客様・メールはすべて作ったダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { decryptPii, hashPii } from "@/lib/pii/crypto";
import { endPiiPool, piiKeys, piiQuery } from "@/lib/pii/db";
import { importInboxMails } from "@/lib/pii/inbox-import";

const config = gmailConfigFromEnv({
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "cs",
  GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"),
  AUTH_ALLOWED_DOMAIN: "zerobit.example",
})!;
const INBOX = ["info@zerobit.example", "support@zerobit.example"];
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const T0 = Date.parse("2026-12-14T01:00:00Z");

type Fake = { id: string; threadId: string; at: number; headers: Record<string, string>; body: string };
const fake: Fake[] = [
  {
    id: "1a00000000000001", threadId: "1b00000000000001", at: T0,
    headers: { From: "購入者 <dummybuyer01@marketplace.amazon.co.jp>", To: "support@zerobit.example", Subject: "注文 250-1100223-0000077 について" },
    body: "届いたPCの電源が入りません。",
  },
  {
    id: "1a00000000000002", threadId: "1b00000000000002", at: T0 + 60_000,
    headers: { From: `=?UTF-8?B?${Buffer.from("テスト 花子").toString("base64")}?= <hanako.test@example.jp>`, To: "info@zerobit.example", Subject: "修理の相談" },
    body: "ZB-2609-0118 のファンがうるさいです。\n\n-- \nテスト 花子",
  },
  {
    id: "1a00000000000003", threadId: "1b00000000000002", at: T0 + 3_600_000,
    headers: { From: "hanako.test@example.jp", To: "info@zerobit.example", Subject: "Re: 修理の相談" },
    body: "追記です。夜だけうるさいです。",
  },
  { id: "1a00000000000004", threadId: "1b00000000000004", at: T0, headers: { From: "owner@zerobit.example", To: "info@zerobit.example", Subject: "社内" }, body: "社内のテスト" },
  { id: "1a00000000000005", threadId: "1b00000000000005", at: T0, headers: { From: "order@mail.dospara.co.jp", To: "support@zerobit.example", Subject: "ご注文" }, body: "ご注文ありがとうございます" },
];
let asked = "";
const fakeGoogle = (async (input: string | URL) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
  if (url.pathname.endsWith("/messages")) {
    asked = url.searchParams.get("q") ?? "";
    return json({ messages: fake.map((m) => ({ id: m.id, threadId: m.threadId })) });
  }
  const m = fake.find((x) => x.id === url.pathname.split("/").pop());
  if (!m) return json({}, 404);
  return json({
    id: m.id,
    threadId: m.threadId,
    internalDate: String(m.at),
    payload: { mimeType: "text/plain", headers: Object.entries(m.headers).map(([name, value]) => ({ name, value })), body: { data: b64(m.body) } },
  });
}) as unknown as typeof fetch;

const THREADS = fake.map((m) => m.threadId);
type Conv = { id: number; channel: string; mailbox: string | null; status: string; reply_due_at: Date | null; last_inbound_at: Date; unit_id: number | null; order_id: number | null; subject: string | null };
const convs = () =>
  query<Conv>(
    `SELECT id, channel, mailbox, status, reply_due_at, last_inbound_at, unit_id, order_id, subject
       FROM core.conversations WHERE external_thread_id = ANY($1) ORDER BY external_thread_id`,
    [THREADS],
  );

beforeAll(async () => {
  const [owner] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  await saveGmailConnection(owner.id, config, "1//RT-inbox-dummy", "owner@zerobit.example");
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("受信箱の取り込み", () => {
  it("問い合わせ用のあて先だけを Gmail に頼み、取り込む・取り込まないを分ける", async () => {
    const r = await importInboxMails(config, INBOX, { kind: "system" }, "scheduled", 3, fakeGoogle);
    expect(r).toEqual({ ok: true, summary: { listed: 5, imported: 3, amazon: 1, skipped: 2, duplicate: 0, errors: 0, excluded: 0 }, conversationIds: expect.any(Array), classifyIds: [] });
    // 新しいメッセージが入った会話（返信の下書きを頼む先）：Amazon 1つと、Gmail 1つ（2通）
    if (r.ok) expect(new Set(r.conversationIds).size).toBe(2);
    expect(asked).toContain("{to:info@zerobit.example to:support@zerobit.example}");
    const log = await query<{ gmail_id: string; result: string; skip_reason: string | null }>(
      `SELECT gmail_id, result, skip_reason FROM core.inbox_mails WHERE gmail_id = ANY($1) ORDER BY gmail_id`,
      [fake.map((m) => m.id)],
    );
    expect(log.map((l) => [l.result, l.skip_reason])).toEqual([
      ["imported", null], ["imported", null], ["imported", null], ["skipped", "internal"], ["skipped", "shop"],
    ]);
  });

  it("Amazon は24時間の期限、Gmail は同じスレッドを1つの会話に。番号から個体・注文をひもづける。件名は core に置かない", async () => {
    const [amazon, gmail] = await convs();
    const [unit] = await query<{ id: number }>(`SELECT id FROM core.units WHERE mgmt_no = 'ZB-2609-0118'`);
    const [order] = await query<{ id: number }>(`SELECT id FROM core.orders WHERE external_order_no = '250-1100223-0000077'`);
    expect(amazon).toMatchObject({ channel: "amazon", mailbox: "support@zerobit.example", status: "needs_reply", order_id: order.id, subject: null });
    expect(amazon.reply_due_at?.toISOString()).toBe(new Date(T0 + 24 * 3_600_000).toISOString());
    expect(gmail).toMatchObject({ channel: "gmail", mailbox: "info@zerobit.example", status: "needs_reply", unit_id: unit.id, reply_due_at: null, subject: null });
    expect(gmail.last_inbound_at.toISOString()).toBe(new Date(T0 + 3_600_000).toISOString());
    const msgs = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.messages WHERE conversation_id = $1 AND direction = 'in'`, [gmail.id]);
    expect(msgs[0].n).toBe(2);
  });

  it("件名・相手・本文は暗号化して pii にある（窓口で読み戻せる）。アプリ本体の表・記録には出ない", async () => {
    const [, gmail] = await convs();
    const keys = piiKeys();
    const [hd] = await piiQuery<{ subject_enc: Buffer; counterpart_enc: Buffer; counterpart_hash: Buffer }>(
      `SELECT subject_enc, counterpart_enc, counterpart_hash FROM pii.conversation_headers WHERE conversation_id = $1`,
      [gmail.id],
    );
    expect(decryptPii(keys, hd.subject_enc)).toBe("修理の相談");
    expect(decryptPii(keys, hd.counterpart_enc)).toBe("テスト 花子 <hanako.test@example.jp>");
    expect(hd.counterpart_hash.equals(hashPii(keys, "hanako.test@example.jp"))).toBe(true);
    const bodies = await piiQuery<{ body_enc: Buffer }>(
      `SELECT b.body_enc FROM pii.message_bodies b JOIN core.messages m ON m.id = b.message_id WHERE m.conversation_id = $1 ORDER BY m.created_at`,
      [gmail.id],
    );
    expect(bodies.map((b) => decryptPii(keys, b.body_enc))).toEqual([fake[1].body, fake[2].body]);
    expect(bodies[0].body_enc.toString("utf8")).not.toContain("ファン");

    const visible = JSON.stringify([
      await convs(),
      await query(`SELECT * FROM core.messages WHERE conversation_id = $1`, [gmail.id]),
      await query(`SELECT * FROM core.inbox_mails`),
      await query(`SELECT summary, error FROM core.integration_runs WHERE kind = 'gmail_inbox'`),
    ]);
    for (const word of ["花子", "hanako", "修理の相談", "ファン", "dummybuyer01", "電源"]) expect(visible).not.toContain(word);
    await expect(getPool().query("SELECT * FROM pii.message_bodies")).rejects.toThrow(/permission denied/);
  });

  it("読んだメールは読まない。返信済みの会話に新しいメールが来たら、返信待ちに戻る", async () => {
    const [amazon] = await convs();
    await getPool().query(`UPDATE core.conversations SET status = 'waiting_customer', reply_due_at = NULL WHERE id = $1`, [amazon.id]);
    fake.push({
      id: "1a00000000000006", threadId: "1b00000000000001", at: T0 + 7_200_000,
      headers: { From: "dummybuyer01@marketplace.amazon.co.jp", To: "support@zerobit.example", Subject: "Re: 注文" }, body: "まだ直りません",
    });
    const r = await importInboxMails(config, INBOX, { kind: "system" }, "manual", 3, fakeGoogle);
    expect(r).toEqual({ ok: true, summary: { listed: 6, imported: 1, amazon: 1, skipped: 0, duplicate: 0, errors: 0, excluded: 0 }, conversationIds: [expect.any(Number)], classifyIds: [] });
    const [again] = await convs();
    expect(again.status).toBe("needs_reply");
    expect(again.reply_due_at?.toISOString()).toBe(new Date(T0 + 7_200_000 + 24 * 3_600_000).toISOString());
  });
});
