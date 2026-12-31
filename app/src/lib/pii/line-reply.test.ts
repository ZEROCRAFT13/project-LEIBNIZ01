// LINE の返信（テスト用 DB。LINE はまねる。お客様はすべて作ったダミー）
import { afterAll, beforeAll, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { parseLineEvents } from "@/lib/line/calc";
import { endPiiPool } from "@/lib/pii/db";
import { getConversation } from "@/lib/pii/inbox";
import { receiveLineEvents } from "@/lib/pii/line-inbox";
import { saveReplyDraft, sendReply } from "@/lib/pii/reply";

const line = { secret: "0".repeat(32), token: "t".repeat(60) };
const U = `U${"d".repeat(32)}`;
const pushed: { key: string | null; body: { to: string; messages: { text: string }[] } }[] = [];
let status: number | "down" = 200;
const f = (async (url: string | URL, init?: RequestInit) => {
  if (String(url).includes("/profile/")) return Response.json({ displayName: "ダミー" });
  pushed.push({ key: new Headers(init?.headers).get("X-Line-Retry-Key"), body: JSON.parse(String(init?.body)) });
  if (status === "down") throw new Error("つながらない");
  return Response.json({ sentMessages: [{ id: String(9000 + pushed.length) }] }, { status });
}) as typeof fetch;
const deps = { config: null, inboxAddresses: null, line, f };
let staff: { kind: "user"; userId: number };
let id = 0;
let n = 500;
const arrive = async () => {
  const events = parseLineEvents(JSON.stringify({ events: [{ type: "message", mode: "active", timestamp: Date.now(), source: { type: "user", userId: U }, message: { type: "text", id: String(++n), text: "ダミーの質問" } }] }))!;
  [id] = (await receiveLineEvents(line, events, f)).conversationIds;
};

beforeAll(async () => {
  const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  staff = { kind: "user", userId: o.id };
  await arrive();
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

it("下書きは送らない。人が承認して送ると1通だけ届き、お客様の返事待ちになる", async () => {
  expect((await saveReplyDraft(staff, id, "あ".repeat(5001))).ok).toBe(false);
  expect((await saveReplyDraft(staff, id, "ダミーの返信")).ok).toBe(true);
  expect(pushed).toHaveLength(0);
  expect((await sendReply({ kind: "system" }, id, deps)).ok).toBe(false);
  expect((await sendReply(staff, id, { ...deps, line: null })).ok).toBe(false);
  expect(pushed).toHaveLength(0);
  expect(await sendReply(staff, id, deps)).toEqual({ ok: true, message: "LINE で送りました。" });
  expect(pushed[0].body).toEqual({ to: U, messages: [{ type: "text", text: "ダミーの返信" }] });
  expect(pushed[0].key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(await getConversation(id)).toMatchObject({ status: "waiting_customer", draft: null });
  expect((await sendReply(staff, id, deps)).ok).toBe(false); // もう下書きがない
  expect(pushed).toHaveLength(1);
});

it("断られたら下書きに戻り、直して送ると新しい鍵になる", async () => {
  await arrive();
  await saveReplyDraft(staff, id, "2通目");
  status = 429;
  expect((await sendReply(staff, id, deps)).message).toContain("通数");
  expect((await getConversation(id))!.draft).toMatchObject({ status: "draft" });
  status = 200;
  await saveReplyDraft(staff, id, "2通目（直した）");
  expect((await sendReply(staff, id, deps)).ok).toBe(true);
  const [a, b] = pushed.slice(-2);
  expect(b.key).not.toBe(a.key);
});

it("送れたか分からないときは送る途中のまま残り、同じ鍵・同じ本文で送り直す。もう届いていれば（409）送信済みにする", async () => {
  await arrive();
  await saveReplyDraft(staff, id, "3通目");
  status = "down";
  expect((await sendReply(staff, id, deps)).ok).toBe(false);
  expect((await getConversation(id))!.draft).toMatchObject({ status: "approved" });
  expect((await saveReplyDraft(staff, id, "書き換え")).ok).toBe(false);
  status = 409;
  expect((await sendReply(staff, id, deps)).ok).toBe(true);
  const [a, b] = pushed.slice(-2);
  expect(b).toEqual(a);
  status = 200;
});

it("送りかけてから1日近くたったら、勝手に送り直さず、人に確かめてもらう", async () => {
  await arrive();
  await saveReplyDraft(staff, id, "4通目");
  status = "down";
  await sendReply(staff, id, deps);
  status = 200;
  await withActor(staff, (c) => c.query(`UPDATE core.messages SET approved_at = now() - interval '24 hours' WHERE conversation_id = $1 AND status = 'approved'`, [id]));
  const count = pushed.length;
  expect((await sendReply(staff, id, deps)).message).toContain("LINE 公式アカウントの画面");
  expect(pushed).toHaveLength(count);
  expect((await sendReply(staff, id, deps)).ok).toBe(true); // 確かめたあとに押せば送る
});

it("送り直しで断られたら、前の分が届いていないかを確かめてもらう", async () => {
  await arrive();
  await saveReplyDraft(staff, id, "5通目");
  status = "down";
  await sendReply(staff, id, deps);
  status = 429;
  expect((await sendReply(staff, id, deps)).message).toContain("届いていないか");
  expect((await getConversation(id))!.draft).toMatchObject({ status: "draft" });
});
