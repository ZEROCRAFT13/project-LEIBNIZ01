// 受信箱の画面に出すもの（テスト用 DB。お客様・メールはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { encryptPii, hashPii } from "@/lib/pii/crypto";
import { endPiiPool, piiKeys, withPiiActor } from "@/lib/pii/db";
import { getConversation, inboxCounts, listInbox, setConversationStatus } from "@/lib/pii/inbox";

let owner: number;
const ids: Record<string, number> = {};

async function make(key: string, o: { channel: "gmail" | "amazon"; mailbox: string | null; thread: string; due: Date | null; from: string; subject: string; bodies: string[]; mgmtNo?: string; orderNo?: string }) {
  const keys = piiKeys();
  ids[key] = await withPiiActor({ kind: "system" }, async (c) => {
    const unit = o.mgmtNo ? (await c.query<{ id: number }>(`SELECT id FROM core.units WHERE mgmt_no = $1`, [o.mgmtNo])).rows[0]?.id : null;
    const order = o.orderNo ? (await c.query<{ id: number }>(`SELECT id FROM core.orders WHERE external_order_no = $1`, [o.orderNo])).rows[0]?.id : null;
    const conv = (
      await c.query<{ id: number }>(
        `INSERT INTO core.conversations (channel, mailbox, external_thread_id, unit_id, order_id, reply_due_at, last_inbound_at)
         VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING id`,
        [o.channel, o.mailbox, o.thread, unit ?? null, order ?? null, o.due],
      )
    ).rows[0].id;
    const addr = /<([^>]+)>/.exec(o.from)?.[1] ?? o.from;
    await c.query(`INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash) VALUES ($1, $2, $3, $4)`, [
      conv, encryptPii(keys, o.subject), encryptPii(keys, o.from), hashPii(keys, addr),
    ]);
    let i = 0;
    for (const b of o.bodies) {
      const m = await c.query<{ id: number }>(
        `INSERT INTO core.messages (conversation_id, direction, author_kind, status, created_at) VALUES ($1, 'in', 'customer', 'received', now() + $2 * interval '1 minute') RETURNING id`,
        [conv, i++],
      );
      await c.query(`INSERT INTO pii.message_bodies (message_id, body_enc) VALUES ($1, $2)`, [m.rows[0].id, encryptPii(keys, b)]);
    }
    return conv;
  });
}

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await make("amazon", {
    channel: "amazon", mailbox: "support@zerobit.example", thread: "2b00000000000001", due: new Date(Date.now() - 60_000),
    from: "dummybuyer02@marketplace.amazon.co.jp", subject: "注文について", bodies: ["届いたPCの電源が入りません。"], orderNo: "250-1100223-0000077",
  });
  await make("gmail", {
    channel: "gmail", mailbox: "info@zerobit.example", thread: "2b00000000000002", due: null,
    from: "テスト 次郎 <jiro.test@example.jp>", subject: "修理の相談", bodies: ["ZB-2609-0118 のファンがうるさいです。", "追記です。\n\n-- \nテスト 次郎"], mgmtNo: "ZB-2609-0118",
  });
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("受信箱の画面", () => {
  it("返信待ちの数（チャネルごと・期限切れ・あて先ごと）", async () => {
    const c = await inboxCounts();
    expect(c.needsReply.amazon).toBeGreaterThanOrEqual(1);
    expect(c.overdue).toBeGreaterThanOrEqual(1);
    expect(c.mailboxes.find((m) => m.mailbox === "info@zerobit.example")?.needsReply).toBeGreaterThanOrEqual(1);
  });

  it("一覧：相手・件名・最後の本文の頭を復号して出す。Amazon の中継アドレスは出さない", async () => {
    const gmail = (await listInbox({ channel: "gmail", mailbox: "info@zerobit.example", spam: false })).find((r) => r.id === ids.gmail);
    expect(gmail).toMatchObject({ name: "テスト 次郎", subject: "修理の相談", preview: "追記です。", mgmtNo: "ZB-2609-0118", status: "needs_reply" });
    const amazon = (await listInbox({ channel: "amazon", mailbox: null, spam: false })).find((r) => r.id === ids.amazon);
    expect(amazon).toMatchObject({ name: "Amazon の購入者", orderNo: "250-1100223-0000077" });
    expect(JSON.stringify(amazon)).not.toContain("dummybuyer02");
    expect((await listInbox({ channel: "gmail", mailbox: "support@zerobit.example", spam: false })).some((r) => r.id === ids.gmail)).toBe(false);
  });

  it("会話：メッセージは古い順、署名は除き、全文も持つ。個体・注文をひもづけて出す", async () => {
    const g = (await getConversation(ids.gmail))!;
    expect(g.messages.map((m) => m.text)).toEqual(["ZB-2609-0118 のファンがうるさいです。", "追記です。"]);
    expect(g.messages[1].fullText).toContain("テスト 次郎");
    expect(g.unit).toMatchObject({ mgmtNo: "ZB-2609-0118" });
    expect(g.counterpart).toBe("テスト 次郎 <jiro.test@example.jp>");
    const a = (await getConversation(ids.amazon))!;
    expect(a.order).toMatchObject({ orderNo: "250-1100223-0000077" });
    expect(a.counterpart).toBeNull();
    expect(await getConversation(999_999_999)).toBeNull();
  });

  it("状態を人が変える：返信した → 期限が消える。迷惑メール → 一覧から外れて迷惑メールに。できない変え方は断る", async () => {
    const user = { kind: "user" as const, userId: owner };
    expect(await setConversationStatus(user, ids.amazon, "waiting_customer")).toMatchObject({ ok: true });
    const [a] = await query<{ status: string; reply_due_at: Date | null }>(`SELECT status, reply_due_at FROM core.conversations WHERE id = $1`, [ids.amazon]);
    expect(a).toEqual({ status: "waiting_customer", reply_due_at: null });
    expect(await setConversationStatus(user, ids.amazon, "spam")).toMatchObject({ ok: false });

    expect(await setConversationStatus(user, ids.gmail, "spam")).toMatchObject({ ok: true });
    expect((await listInbox({ channel: "gmail", mailbox: null, spam: false })).some((r) => r.id === ids.gmail)).toBe(false);
    expect((await listInbox({ channel: "gmail", mailbox: null, spam: true })).some((r) => r.id === ids.gmail)).toBe(true);
    expect(await setConversationStatus(user, ids.gmail, "needs_reply")).toMatchObject({ ok: true });

    const [log] = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM core.conversations WHERE id = ANY($1)`, [[ids.amazon, ids.gmail]],
    );
    expect(log.n).toBe(2);
  });
});
