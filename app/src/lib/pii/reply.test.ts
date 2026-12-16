// 受信箱の返信：下書き → 承認して送る（テスト用 DB。Google と Gmail はまねる。お客様・メールはすべて作ったダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { decryptPii, encryptPii, hashPii } from "@/lib/pii/crypto";
import { endPiiPool, piiKeys, piiQuery, withPiiActor } from "@/lib/pii/db";
import { getConversation } from "@/lib/pii/inbox";
import { discardReplyDraft, saveReplyDraft, sendReply } from "@/lib/pii/reply";
import { getSignatures, saveSignatures } from "@/lib/inbox-settings";

const config = gmailConfigFromEnv({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "cs", GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"), AUTH_ALLOWED_DOMAIN: "zerobit.example" })!;
const INBOX = ["info@zerobit.example", "support@zerobit.example"];
let owner = 0;
let actor: { kind: "user"; userId: number };

type Sent = { raw: string; threadId?: string };
let sent: Sent[] = [];
let sendStatus = 200;
let sendThrows = false;
let sendAs = [{ sendAsEmail: "info@zerobit.example", isPrimary: true }, { sendAsEmail: "support@zerobit.example", verificationStatus: "accepted" }];
let searchHit: string | null = null;
let n = 0;
const fake = (async (input: string | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
  if (url.pathname.endsWith("/settings/sendAs")) return json({ sendAs });
  if (url.pathname.endsWith("/messages/send")) {
    if (sendThrows) throw new Error("network");
    const b = JSON.parse(String(init?.body)) as { raw: string; threadId?: string };
    if (sendStatus !== 200) return json({ error: { message: "x" } }, sendStatus);
    sent.push({ raw: Buffer.from(b.raw, "base64url").toString("utf8"), threadId: b.threadId });
    return json({ id: `5e${String(++n).padStart(14, "0")}` });
  }
  if (url.pathname.endsWith("/messages")) return json(searchHit ? { messages: [{ id: searchHit }] } : {});
  if (/\/messages\/[0-9a-f]+$/.test(url.pathname)) {
    return json({
      id: url.pathname.split("/").pop(),
      payload: { headers: [{ name: "From", value: "購入者 <dummybuyer09@marketplace.amazon.co.jp>" }, { name: "Message-ID", value: "<in.0001@marketplace.amazon.co.jp>" }] },
    });
  }
  return json({}, 404);
}) as unknown as typeof fetch;

async function makeConversation(thread: string, mailbox: string): Promise<number> {
  const keys = piiKeys();
  return withPiiActor({ kind: "system" }, async (c) => {
    const conv = (
      await c.query<{ id: number }>(
        `INSERT INTO core.conversations (channel, mailbox, external_thread_id, reply_due_at, last_inbound_at) VALUES ('amazon', $1, $2, now() + interval '1 day', now()) RETURNING id`,
        [mailbox, thread],
      )
    ).rows[0].id;
    await c.query(`INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash) VALUES ($1, $2, $3, $4)`, [
      conv, encryptPii(keys, "注文について"), encryptPii(keys, "dummybuyer09@marketplace.amazon.co.jp"), hashPii(keys, "dummybuyer09@marketplace.amazon.co.jp"),
    ]);
    const m = await c.query<{ id: number }>(
      `INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id) VALUES ($1, 'in', 'customer', 'received', $2) RETURNING id`,
      [conv, `4a${thread.slice(2)}`],
    );
    await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.rows[0].id, encryptPii(keys, "届いたPCの電源が入りません。")]);
    return conv;
  });
}

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  actor = { kind: "user", userId: owner };
  await saveGmailConnection(owner, config, "refresh-dummy", "info@zerobit.example", true);
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("受信箱の返信", () => {
  it("下書きを保存しても送らない。承認して送ると、受け取ったアドレスから同じスレッドに送り、返事待ちにする", async () => {
    sent = [];
    const id = await makeConversation("3b00000000000001", "support@zerobit.example");
    expect(await saveReplyDraft(actor, id, "テスト様\n\nお問い合わせありがとうございます。")).toMatchObject({ ok: true });
    expect(await saveReplyDraft(actor, id, "テスト様\n\n電源ケーブルをご確認ください。")).toMatchObject({ ok: true }); // 書き直し（1つだけ）
    expect(sent).toHaveLength(0);
    const before = await getConversation(id);
    expect(before?.draft).toMatchObject({ status: "draft", text: "テスト様\n\n電源ケーブルをご確認ください。" });
    expect(before?.messages).toHaveLength(1);

    const r = await sendReply(actor, id, { config, inboxAddresses: INBOX, f: fake, now: new Date("2026-12-16T05:00:00Z"), random: "abc" });
    expect(r).toEqual({ ok: true, message: "support@zerobit.example から送りました。" });
    expect(sent).toHaveLength(1);
    expect(sent[0].threadId).toBe("3b00000000000001");
    expect(sent[0].raw).toContain("From: support@zerobit.example\r\nTo: dummybuyer09@marketplace.amazon.co.jp\r\n");
    expect(sent[0].raw).toContain("In-Reply-To: <in.0001@marketplace.amazon.co.jp>");
    const after = await getConversation(id);
    expect(after).toMatchObject({ status: "waiting_customer", replyDueAt: null, draft: null });
    expect(after?.messages.at(-1)).toMatchObject({ direction: "out", status: "sent", text: "テスト様\n\n電源ケーブルをご確認ください。" });
    const [m] = await query<{ approved_by: number; sent_by: number; rfc822_message_id: string }>(
      `SELECT approved_by, sent_by, rfc822_message_id FROM core.messages WHERE conversation_id = $1 AND direction = 'out'`, [id],
    );
    expect(m).toMatchObject({ approved_by: owner, sent_by: owner, rfc822_message_id: "<zb.mxpnvvk0.abc@zerobit.example>" });
  });

  it("送信元にないアドレス・断られたときは送らず下書きに戻す（書き直せる）", async () => {
    sent = [];
    const id = await makeConversation("3b00000000000002", "support@zerobit.example");
    await saveReplyDraft(actor, id, "テスト様\nご連絡ありがとうございます。");
    sendAs = [{ sendAsEmail: "info@zerobit.example", isPrimary: true }];
    expect(await sendReply(actor, id, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: false, message: expect.stringContaining("送信元") });
    sendAs = [{ sendAsEmail: "info@zerobit.example", isPrimary: true }, { sendAsEmail: "support@zerobit.example", verificationStatus: "accepted" }];
    sendStatus = 400;
    expect(await sendReply(actor, id, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: false });
    sendStatus = 200;
    const c = await getConversation(id);
    expect(c?.draft).toMatchObject({ status: "draft", sendError: expect.stringContaining("400") });
    expect(sent).toHaveLength(0);
    expect(await saveReplyDraft(actor, id, "書き直しました。")).toMatchObject({ ok: true });
    expect(await discardReplyDraft(actor, id)).toMatchObject({ ok: true });
    expect((await getConversation(id))?.draft).toBeNull();
  });

  it("送れたか分からないまま止まったら「送る途中」のまま。次は Gmail で探し、送れていたら二重に送らない", async () => {
    sent = [];
    const id = await makeConversation("3b00000000000003", "support@zerobit.example");
    await saveReplyDraft(actor, id, "テスト様\n確認します。");
    sendThrows = true;
    expect(await sendReply(actor, id, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: false, message: expect.stringContaining("確かめてから") });
    sendThrows = false;
    expect((await getConversation(id))?.draft?.status).toBe("approved");
    expect(await saveReplyDraft(actor, id, "書き換え")).toMatchObject({ ok: false }); // 送る途中は書き換えない
    searchHit = "5e99999999999999";
    expect(await sendReply(actor, id, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: true, message: expect.stringContaining("二重には") });
    searchHit = null;
    expect(sent).toHaveLength(0);
    const [m] = await query<{ status: string; external_message_id: string }>(`SELECT status, external_message_id FROM core.messages WHERE conversation_id = $1 AND direction = 'out'`, [id]);
    expect(m).toEqual({ status: "sent", external_message_id: "5e99999999999999" });
    const [b] = await piiQuery<{ body_enc: Buffer }>(`SELECT b.body_enc FROM pii.message_bodies b JOIN core.messages m ON m.id = b.message_id WHERE m.conversation_id = $1 AND m.direction = 'out'`, [id]);
    expect(decryptPii(piiKeys(), b.body_enc)).toBe("テスト様\n確認します。");
  });

  it("受信箱のアドレスでない会話・送信の許可がない・本番でない環境では送らない", async () => {
    const id = await makeConversation("3b00000000000004", "other@zerobit.example");
    await saveReplyDraft(actor, id, "テスト");
    expect(await sendReply(actor, id, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: false, message: expect.stringContaining("受信箱のアドレス") });
    expect(await sendReply(actor, id, { config: null, inboxAddresses: null, f: fake })).toMatchObject({ ok: false });
    expect(await sendReply({ kind: "system" } as never, id, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: false, message: "送るのは人だけです。" });
    const id2 = await makeConversation("3b00000000000005", "info@zerobit.example");
    await saveReplyDraft(actor, id2, "テスト");
    await saveGmailConnection(owner, config, "refresh-dummy", "info@zerobit.example", false);
    expect(await sendReply(actor, id2, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: false, message: expect.stringContaining("送信の許可") });
    await saveGmailConnection(owner, config, "refresh-dummy", "info@zerobit.example", true);
  });

  it("送るときに、チャネルの署名を最後に付けて送り、送った本文にも残す（二重には付けない）", async () => {
    sent = [];
    expect(await saveSignatures(actor, { gmail: "――\nテスト店\nsupport@zerobit.example", amazon: "――\nテスト店 サポート" })).toMatchObject({ ok: true });
    expect(await saveSignatures(actor, { gmail: "", amazon: "テスト店 https://example.jp" })).toMatchObject({ ok: false });
    expect(await getSignatures()).toEqual({ gmail: "――\nテスト店\nsupport@zerobit.example", amazon: "――\nテスト店 サポート" });
    const id = await makeConversation("3b00000000000006", "support@zerobit.example");
    await saveReplyDraft(actor, id, "テスト様\n確認しました。");
    expect(await sendReply(actor, id, { config, inboxAddresses: INBOX, f: fake })).toMatchObject({ ok: true });
    const body = Buffer.from(sent[0].raw.split("\r\n\r\n")[1].replace(/\r\n/g, ""), "base64").toString("utf8");
    expect(body).toBe("テスト様\r\n確認しました。\r\n\r\n――\r\nテスト店 サポート"); // Amazon 用（連絡先なし）
    expect((await getConversation(id))?.messages.at(-1)?.text).toBe("テスト様\n確認しました。\n\n――\nテスト店 サポート");
    const id2 = await makeConversation("3b00000000000007", "support@zerobit.example");
    await saveReplyDraft(actor, id2, "テスト様\n了解です。\n\n――\nテスト店 サポート");
    await sendReply(actor, id2, { config, inboxAddresses: INBOX, f: fake });
    expect((await getConversation(id2))?.messages.at(-1)?.text).toBe("テスト様\n了解です。\n\n――\nテスト店 サポート");
    await saveSignatures(actor, { gmail: "", amazon: "" });
  });
});
