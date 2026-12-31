// LINE の受信箱（テスト用 DB。LINE はまねる。お客様はすべて作ったダミー）
import { createHmac } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/line/webhook/route";
import { getPool, query } from "@/lib/db";
import { saveLineAck } from "@/lib/inbox-settings";
import { endPiiPool, piiQuery } from "@/lib/pii/db";
import { getConversation, inboxCounts, listInbox, setConversationStatus } from "@/lib/pii/inbox";

const SECRET = "0123456789abcdef0123456789abcdef";
process.env.LINE_CHANNEL_SECRET = SECRET;
process.env.LINE_CHANNEL_TOKEN = "dummy-token-".repeat(5);
const U = `U${"b".repeat(32)}`;
let profile = 200;
const f = vi.fn(async (...args: Parameters<typeof fetch>) => {
  void args;
  return new Response(JSON.stringify({ displayName: "ダミー 太郎" }), { status: profile });
});
vi.stubGlobal("fetch", f);
afterAll(async () => {
  vi.unstubAllGlobals();
  await endPiiPool();
  await getPool().end();
});

const post = (events: unknown[], signature?: string) => {
  const body = JSON.stringify({ destination: U, events });
  return POST(
    new NextRequest("https://app.dummy.test/api/line/webhook", {
      method: "POST",
      body,
      headers: { "x-line-signature": signature ?? createHmac("sha256", SECRET).update(body).digest("base64") },
    }),
  );
};
const text = (id: string, t: string, userId = U) => ({ type: "message", mode: "active", timestamp: Date.now(), source: { type: "user", userId }, message: { type: "text", id, text: t } });
const line = () => listInbox({ channel: "line", mailbox: null, spam: false });

describe("LINE の受信箱", () => {
  it("署名の合わない知らせは断り、何も入れない。LINE の「検証」（空の知らせ）には 200 を返す", async () => {
    expect((await post([text("1", "x")], "AAAA")).status).toBe(401);
    expect(await line()).toEqual([]);
    expect((await post([])).status).toBe(200);
  });

  it("受信箱に入り、個体を照合し、同じ知らせが2回届いても1つ。続きは同じ会話に入る", async () => {
    profile = 404;
    expect((await post([text("100", "ZB-2609-0118 の電源が入りません")])).status).toBe(200);
    expect((await line())[0].name).toBe("LINE のお客様");
    profile = 200;
    expect((await post([text("100", "ZB-2609-0118 の電源が入りません")])).status).toBe(200);
    expect((await post([text("101", "> よろしくお願いします")])).status).toBe(200);
    const rows = await line();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: "ダミー 太郎", mgmtNo: "ZB-2609-0118", status: "needs_reply" });
    expect((await inboxCounts()).needsReply.line).toBe(1);
    const c = (await getConversation(rows[0].id))!;
    expect(c.counterpart).toBeNull();
    expect(c.messages.map((m) => m.text)).toEqual(["ZB-2609-0118 の電源が入りません", "> よろしくお願いします"]);
    // ユーザー ID は、暗号化していないところに残さない
    const [plain] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.conversations WHERE external_thread_id LIKE '%' || $1 || '%'`, [U]);
    expect(plain.n).toBe(0);
  });

  it("名前を知っている相手には、もう聞かない。別の人は別の会話になる", async () => {
    const n = f.mock.calls.length;
    await post([text("102", "追加です")]);
    expect(f.mock.calls.length).toBe(n);
    await post([text("103", "別の人です", `U${"c".repeat(32)}`)]);
    expect(await line()).toHaveLength(2);
  });

  it("対応済みにしても、続きが届いたら返信待ちに戻る", async () => {
    const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
    const id = (await line()).find((r) => r.mgmtNo)!.id;
    await setConversationStatus({ kind: "user", userId: o.id }, id, "closed");
    await post([text("104", "まだ直りません")]);
    expect((await getConversation(id))!.status).toBe("needs_reply");
  });

  it("お客様が送信を取り消したら、本文を消して、取り消したことだけを出す", async () => {
    const id = (await line()).find((r) => r.mgmtNo)!.id;
    const undo = { type: "unsend", mode: "active", timestamp: Date.now(), source: { type: "user", userId: U }, unsend: { messageId: "104" } };
    expect((await post([undo, undo])).status).toBe(200);
    expect((await getConversation(id))!.messages.at(-1)!.text).toBe("（お客様が送信を取り消しました）");
    const [m] = await query<{ id: number }>(`SELECT id FROM core.messages WHERE external_message_id = 'line:104'`);
    expect(await piiQuery(`SELECT 1 FROM pii.message_bodies WHERE message_id = $1`, [m.id])).toEqual([]);
  });

  it("自動の案内は、設定した文を、やり取りの始まりに1回だけ返す", async () => {
    const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
    const replies = () => f.mock.calls.filter(([url]) => String(url).endsWith("/message/reply"));
    const ask = (id: string, user: string, at = Date.now(), extra = {}) => post([{ ...text(id, "ダミー", `U${user.repeat(32)}`), timestamp: at, replyToken: `reply-token-${id}`, ...extra }]);
    await ask("200", "1");
    expect(replies()).toHaveLength(0); // はじめは空なので返さない
    expect((await saveLineAck({ kind: "user", userId: o.id }, "あ".repeat(501))).ok).toBe(false);
    expect((await saveLineAck({ kind: "user", userId: o.id }, "受け付けました（ダミー）")).ok).toBe(true);
    await ask("201", "2", Date.now(), { deliveryContext: { isRedelivery: true } });
    expect(replies()).toHaveLength(0); // 送り直された知らせには返さない
    await ask("202", "3");
    await ask("202", "3");
    await ask("203", "3");
    expect(replies()).toHaveLength(1);
    expect(JSON.parse(String(replies()[0][1]!.body))).toEqual({ replyToken: "reply-token-202", messages: [{ type: "text", text: "受け付けました（ダミー）" }] });
    await ask("204", "3", Date.now() + 25 * 3_600_000);
    expect(replies()).toHaveLength(2);
    const row = (await line()).find((r) => r.preview === "ダミー" && r.lastAt.getTime() > Date.now() + 3_600_000)!; // 一覧の1行目は、案内ではなくお客様の文
    const c = (await getConversation(row.id))!;
    expect(c.status).toBe("needs_reply");
    expect(c.messages.filter((m) => m.authorKind === "auto_reply").map((m) => m.text)).toEqual(["受け付けました（ダミー）", "受け付けました（ダミー）"]);
    await saveLineAck({ kind: "user", userId: o.id }, " ");
    await ask("205", "4");
    expect(replies()).toHaveLength(2);
  });

  it("鍵がない環境では、受け口はないことにする", async () => {
    vi.stubEnv("LINE_CHANNEL_SECRET", "");
    expect((await post([])).status).toBe(404);
    vi.unstubAllEnvs();
  });
});
