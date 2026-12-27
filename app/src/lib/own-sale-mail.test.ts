// 自社が Amazon で売った注文の知らせを、仕入れにしない（テスト用 DB。Google と Gmail はまねる。メールはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { JOB_KINDS } from "@/lib/ai/jobs";
import { getPool, query, withActor } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { importPurchaseMails, useGmailForTest } from "@/lib/gmail/import";
import { amazonOrderNos, isFbaSaleNotice } from "@/lib/order-mail";
import { listMailEvents } from "@/lib/purchase-mail-events";
import { amazonDeliveredMail, amazonFbaSaleMail, amazonMail, amazonTwoOrdersMail } from "@/test/mail-fixtures";

const config = gmailConfigFromEnv({
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "cs",
  GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"),
  AUTH_ALLOWED_DOMAIN: "zerobit.example",
})!;
const FBA_NO = "503-0000000-0007001";
const BOUGHT_NO = "249-0000000-0007002";
const FBM_NO = "503-0000000-0007003";
const boughtShipped = `Amazon.co.jp ご注文商品を発送しました。\n注文番号 ${BOUGHT_NO}\n追跡番号 DA0000007002`;
const texts: Record<string, string> = {
  "18c0000000007001": amazonFbaSaleMail({ orderNo: FBA_NO, tracking: "DA0000007001" }),
  "18c0000000007002": boughtShipped,
  "18c0000000007003": amazonMail({ orderNo: FBM_NO }), // FBA の文はないが、番号が自社の販売の注文
  "18c0000000007004": amazonFbaSaleMail({ orderNo: "503-0000000-0007004" }), // 初めて読む
  "18c0000000007005": amazonMail({ orderNo: "249-0000000-0007005" }), // 自社が買った注文
};
const fakeGoogle = (async (input: string | URL) => {
  const url = new URL(String(input));
  const json = (body: unknown) => new Response(JSON.stringify(body));
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
  if (url.pathname.endsWith("/messages")) return json({ messages: Object.keys(texts).map((id) => ({ id })) });
  const id = url.pathname.split("/").pop()!;
  return json({ id, internalDate: "1764900000000", payload: { mimeType: "text/plain", body: { data: Buffer.from(texts[id]).toString("base64url") } } });
}) as unknown as typeof fetch;

const messages = () =>
  query<{ id: string; result: string; reader: number }>(`SELECT right(message_id, 1) AS id, result, reader FROM core.gmail_messages WHERE message_id LIKE '18c000000000700%' ORDER BY 1`);

beforeAll(async () => {
  const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  await saveGmailConnection(o.id, config, "1//RT-dummy", "shiire@zerobit.example");
  useGmailForTest(config, fakeGoogle);
  await withActor({ kind: "system" }, async (c) => {
    await c.query(`INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('amazon', $1, now(), 1000)`, [FBM_NO]);
    // 前の読み方で、AI が仕入れのメールとして読んだもの
    const [draft] = (
      await c.query<{ id: number }>(
        `INSERT INTO core.purchase_drafts (source, source_ref, parser, supplier_order_no, lines) VALUES ('email', 'gmail:18c0000000007003', 'ai', $1, '[]') RETURNING id`,
        [FBM_NO],
      )
    ).rows;
    await c.query(
      `INSERT INTO core.gmail_messages (message_id, connection_id, received_at, result, draft_id, shop, ai_read_at, reader)
       SELECT v.id, g.id, now(), v.result, v.draft, 'Amazon.co.jp', now(), 3 FROM core.gmail_connections g,
         (VALUES ('18c0000000007001', 'shipping', NULL::bigint), ('18c0000000007002', 'shipping', NULL), ('18c0000000007003', 'draft', $1::bigint)) AS v(id, result, draft)
        WHERE g.status = 'active'`,
      [draft.id],
    );
    await c.query(
      `INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at, by_ai)
       VALUES ('18c0000000007001', 'amazon', 'Amazon', $1, 'shipped', 'amazon', 'DA0000007001', now(), true),
              ('18c0000000007002', 'amazon', 'Amazon', $2, 'shipped', 'amazon', 'DA0000007002', now(), true)`,
      [FBA_NO, BOUGHT_NO],
    );
  });
});
afterAll(async () => {
  useGmailForTest(null, fetch);
  await getPool().end();
});

describe("自社が Amazon で売った注文の知らせ", () => {
  it("FBA の発送の知らせだけを、文で見分ける。自社が買ったときのメールは当たらない", () => {
    expect(isFbaSaleNotice(amazonFbaSaleMail())).toBe(true);
    for (const t of [amazonMail({}), amazonTwoOrdersMail(), amazonDeliveredMail(), boughtShipped]) expect(isFbaSaleNotice(t)).toBe(false);
    expect(amazonOrderNos(`注文番号 ${FBA_NO} ${FBA_NO} 電話 0503-0000000-00000012`)).toEqual([FBA_NO]);
  });

  it("前に読んだものは、発送の知らせと下書きを片付ける。自社が買った注文はそのまま残す", async () => {
    const r = await importPurchaseMails(config, { kind: "system" }, "scheduled", 60, fakeGoogle);
    expect(r).toMatchObject({ ok: true, summary: { read: 5, drafts: 1, notOrder: 2, errors: 1 } });
    expect(await messages()).toEqual([
      { id: "1", result: "not_order", reader: 4 },
      { id: "2", result: "shipping", reader: 4 },
      { id: "3", result: "not_order", reader: 4 },
      { id: "4", result: "error", reader: 4 }, // AI が読むのを待つ
      { id: "5", result: "draft", reader: 4 },
    ]);
    const events = (await listMailEvents()).map((e) => [e.orderNo, e.status]);
    expect(events).toContainEqual([BOUGHT_NO, "waiting"]);
    expect(events.map((e) => e[0])).not.toContain(FBA_NO);
    expect(await query(`SELECT status FROM core.purchase_mail_events WHERE order_no = $1`, [FBA_NO])).toEqual([{ status: "skipped" }]);
    expect(await query(`SELECT status FROM core.purchase_drafts WHERE supplier_order_no = $1`, [FBM_NO])).toEqual([{ status: "discarded" }]);
    // 一度だけ
    expect(await importPurchaseMails(config, { kind: "system" }, "scheduled", 60, fakeGoogle)).toMatchObject({ ok: true, summary: { read: 0 } });
  });

  it("もう仕入れになっていたら、消さずに ToDo（代表）で知らせる", async () => {
    const [p] = await withActor({ kind: "system" }, async (c) => {
      const p = await c.query<{ id: number }>(
        `INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, payment_method, total_amount)
         SELECT id, '503-0000000-0007009', '2026-12-01', 'card', 1000 FROM core.suppliers WHERE name = 'Amazon' RETURNING id::int AS id`,
      );
      await c.query(
        `INSERT INTO core.purchase_drafts (source, source_ref, parser, supplier_order_no, lines, status, purchase_id) VALUES ('email', 'gmail:18c0000000007001', 'ai', '503-0000000-0007009', '[]', 'confirmed', $1)`,
        [p.rows[0].id],
      );
      await c.query(`UPDATE core.gmail_messages SET result = 'shipping', reader = 3 WHERE message_id = '18c0000000007001'`);
      return p.rows;
    });
    await importPurchaseMails(config, { kind: "system" }, "scheduled", 60, fakeGoogle);
    expect(await query(`SELECT status FROM core.purchases WHERE id = $1 AND status <> 'cancelled'`, [p.id])).toHaveLength(1);
    expect(await query(`SELECT role_code, status FROM core.tasks WHERE source_ref = $1`, [`gmail:own-sale-purchases:${p.id}`])).toEqual([{ role_code: "ceo", status: "todo" }]);
  });

  it("AI には渡す。AI が発送の知らせと読んでも、仕入れにはしない", async () => {
    const [m] = await query<{ id: number }>(`SELECT id::int AS id FROM core.gmail_messages WHERE message_id = '18c0000000007004'`);
    expect(await query(`SELECT status FROM core.ai_jobs WHERE kind = 'read_order_mail' AND subject_id = $1`, [m.id])).toEqual([{ status: "queued" }]);
    const job = { subjectType: "gmail_message", subjectId: m.id };
    const built = await withActor({ kind: "ai" }, (c) => JOB_KINDS.read_order_mail.build(c, job));
    expect(JSON.stringify(built)).toContain("503-0000000-0007004");
    const output = { mail_type: "shipping", shipments: [{ order_no: "503-0000000-0007004", carrier: "amazon", tracking_no: "DA0000000001" }] };
    expect(await withActor({ kind: "ai" }, (c) => JOB_KINDS.read_order_mail.accept(c, job, output))).toEqual({ mailType: "other", ownSale: true });
    expect((await messages())[3].result).toBe("not_order");
    expect(await query(`SELECT 1 FROM core.purchase_mail_events WHERE order_no = '503-0000000-0007004'`)).toHaveLength(0);
  });
});
