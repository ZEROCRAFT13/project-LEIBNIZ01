// 直販のお客様へのメールとお知らせ（テスト用 DB。Google と Gmail はまねる。お客様は作ったダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startUnit } from "@/lib/assembly";
import { getPool, query } from "@/lib/db";
import { confirmDirectOrder, createDirectOrder, getDirectOrder } from "@/lib/direct";
import { linkUnit, markFbmShipped, setOrderTracking, updateFbmOrderInfo } from "@/lib/fbm";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { MAIL_TEXT_VERSION, orderMail, sampleMailData } from "@/lib/order-mail-calc";
import { approveMailText, listOrderMails, listOrderNotices, postOrderNotice, resolveOrderNotice } from "@/lib/order-notices";
import { endPiiPool } from "@/lib/pii/db";
import { getOrderContact, saveOrderEmail } from "@/lib/pii/order-contact";
import { orderMailBlocker, sendOrderMail } from "@/lib/pii/order-mail";
import { orderView } from "@/lib/pii/order-page";
import type { OrderMailKind } from "@/lib/order-mail-calc";

const config = gmailConfigFromEnv({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "cs", GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"), AUTH_ALLOWED_DOMAIN: "zerobit.example" })!;
const sent: string[] = [];
let sendStatus = 200;
const f = (async (input: string | URL, init?: RequestInit) => {
  if (String(input).includes("/messages/send")) {
    if (sendStatus !== 200) return new Response("{}", { status: sendStatus });
    sent.push(Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString("utf8"));
  }
  return new Response(JSON.stringify({ access_token: "AT", id: "5e00000000000001", sendAs: [{ sendAsEmail: "support@zerobit.example", verificationStatus: "accepted" }] }));
}) as unknown as typeof fetch;
const URL_ = "https://app.dummy.test";
let owner: number;
let sku: number;
let order: number;
const send = (kind: OrderMailKind, id = order) => sendOrderMail(owner, id, kind, { config, inboxAddresses: ["support@zerobit.example"], f }, URL_);
const last = () => {
  const [head, body] = sent.at(-1)!.split("\r\n\r\n");
  return { head, body: Buffer.from(body, "base64").toString("utf8") };
};
beforeAll(async () => {
  process.env.PII_ENC_KEY ??= randomBytes(32).toString("base64");
  process.env.PII_HASH_KEY ??= randomBytes(32).toString("base64");
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  sku = (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'"))[0].id;
  order = ((await createDirectOrder(owner, { orderNo: "ML-1", orderedAt: new Date(), shipBy: "2027-01-15", skuId: sku, qty: 1, totalAmount: 199800, note: "社内だけのメモ" })) as { id: number }).id;
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("文面", () => {
  it("注文番号とリンクが入る。文面の見本に、本物らしい鍵は入れない", () => {
    for (const k of ["confirmed", "shipped", "notice"] as const) {
      const m = orderMail(k, sampleMailData("Zero-Craft"));
      expect(m.subject).toMatch(/^【Zero-Craft】.*LX-1001/);
      expect(m.body).toContain("/r/order#k=（お客様ごとの鍵）");
    }
  });
});

describe("送る条件", () => {
  it("代表が文面を認めるまで・Gmail がない・アドレスがないあいだは送らず、理由を返す", async () => {
    await confirmDirectOrder(owner, order);
    expect(await orderMailBlocker(order, URL_)).toContain("代表がまだ確かめていません");
    expect(await send("confirmed")).toMatchObject({ ok: false });
    expect(await approveMailText(owner, "0")).toMatchObject({ ok: false });
    expect(await approveMailText(owner, String(MAIL_TEXT_VERSION))).toMatchObject({ ok: true });
    expect(await orderMailBlocker(order, "https://zerobit.example")).toContain("ZB_PUBLIC_URL");
    expect(await orderMailBlocker(order, URL_)).toContain("Gmail");
    await saveGmailConnection(owner, config, "RT", "support@zerobit.example", true);
    expect(await orderMailBlocker(order, URL_)).toContain("メールアドレスが入っていません");
    expect(await listOrderMails(order)).toEqual([]);
    expect(sent).toEqual([]);
    await saveOrderEmail(owner, order, "dummy.mail@example.com");
    expect(await orderMailBlocker(order, URL_)).toBeNull();
  });
});

describe("メール", () => {
  it("注文確定：内容とリンクを、お客様だけに送る。続けて押しても1通", async () => {
    expect(await send("shipped")).toMatchObject({ ok: false }); // まだ発送していない
    expect(await send("notice")).toMatchObject({ ok: false }); // お知らせがない
    const [a, b] = await Promise.all([send("confirmed"), send("confirmed")]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(sent).toHaveLength(1);
    const { token } = (await getOrderContact(order))!;
    expect(last().head).toContain("To: dummy.mail@example.com");
    for (const t of ["ML-1", "1台", "199,800円", "発送予定日：2027-01-15", `${URL_}/r/order#k=${token}`]) expect(last().body).toContain(t);
    expect(last().body).not.toContain("社内だけのメモ");
    expect(await listOrderMails(order)).toMatchObject([{ kind: "confirmed", ok: true }]);
  });

  it("問題のお知らせ：ページとメールに出て、発送予定日も変わる。解決すると消える", async () => {
    expect(await postOrderNotice(owner, order, " ", "")).toMatchObject({ ok: false });
    expect(await postOrderNotice(owner, order, "部品の入荷が遅れています。", "2027-02-30")).toMatchObject({ ok: false });
    expect(await postOrderNotice(owner, order, "部品の入荷が遅れています。", "2027-01-25")).toMatchObject({ ok: true });
    expect(await postOrderNotice(owner, order, "2つめ", "")).toMatchObject({ ok: false });
    expect(await getDirectOrder(order)).toMatchObject({ shipBy: "2027-01-25" });
    expect(await orderView(order)).toMatchObject({ shipBy: "2027-01-25", notice: { body: "部品の入荷が遅れています。" } });
    expect(await send("notice")).toMatchObject({ ok: true });
    expect(last().body).toContain("部品の入荷が遅れています。");
    expect(await resolveOrderNotice(owner, order)).toMatchObject({ ok: true });
    expect(await resolveOrderNotice(owner, order)).toMatchObject({ ok: false });
    expect(await orderView(order)).toMatchObject({ notice: null });
  });

  it("Amazon の自社出荷では記録だけ。メールは送れない", async () => {
    const [am] = await query<{ id: number; shipBy: string | null }>(`SELECT id, ship_by::text AS "shipBy" FROM core.orders WHERE channel = 'amazon' AND NOT is_fba AND status = 'open' LIMIT 1`);
    expect(await postOrderNotice(owner, am.id, "部品待ち", "2027-03-01")).toMatchObject({ ok: true, message: "記録しました。" });
    expect(await listOrderNotices(am.id)).toMatchObject([{ body: "部品待ち", shipBy: null }]);
    expect((await query<{ s: string | null }>("SELECT ship_by::text AS s FROM core.orders WHERE id = $1", [am.id]))[0].s).toBe(am.shipBy);
    const n = sent.length;
    expect(await send("confirmed", am.id)).toMatchObject({ ok: false });
    expect(await send("notice", am.id)).toMatchObject({ ok: false });
    expect(sent).toHaveLength(n);
  });

  it("発送：追跡番号を知らせる。送れなかったら記録に残り、すぐ送り直せる", async () => {
    const sato = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'sato@zerobit.example'"))[0].id;
    const unit = await startUnit(sato, sku);
    await query(`UPDATE core.units SET status = 'ready', assembled_at = now(), inspected_at = now() WHERE mgmt_no = $1`, [unit]);
    await linkUnit(owner, order, unit);
    await setOrderTracking(owner, order, unit, "1234-5678-9012");
    await updateFbmOrderInfo(owner, order, { carrier: "yamato", note: null });
    expect(await markFbmShipped(owner, order)).toMatchObject({ ok: true });
    sendStatus = 500;
    expect(await send("shipped")).toMatchObject({ ok: false });
    sendStatus = 200;
    expect(await send("shipped")).toMatchObject({ ok: true });
    expect(await send("shipped")).toMatchObject({ ok: false, message: expect.stringContaining("送ったばかり") });
    for (const t of ["ヤマト運輸", "追跡番号：1234-5678-9012"]) expect(last().body).toContain(t);
    expect(last().body).not.toContain(unit);
    expect((await listOrderMails(order)).slice(0, 2).map((m) => m.ok)).toEqual([true, false]);
    expect(await send("confirmed")).toMatchObject({ ok: false }); // 発送したあとに、確定のメールは送らない
  });
});
