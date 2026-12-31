// 製品のページからのお問い合わせ（テスト用 DB。Google と Gmail はまねる。お客様はすべて作ったダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { confirmDirectOrder, createDirectOrder } from "@/lib/direct";
import { findCustomer, requestCode, verifyCode } from "@/lib/pii/customer-login";
import { getOrderContact, saveOrderEmail } from "@/lib/pii/order-contact";
import { endPiiPool, piiQuery } from "@/lib/pii/db";
import { getConversation, inboxCounts, listInbox, setConversationStatus } from "@/lib/pii/inbox";
import { inquiryUnitId, myInquiry, postInquiry } from "@/lib/pii/page-inquiry";
import { INQUIRY_LIMITS, noticeMail, parseInquiry } from "@/lib/pii/page-inquiry-calc";
import { saveReplyDraft, sendReply } from "@/lib/pii/reply";
import { customerTokenForTest } from "@/lib/pii/test-login";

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
let staff: { kind: "user"; userId: number };
let unit = 0;
let me = 0;
let other = 0;
const deps = () => ({ config, inboxAddresses: ["support@zerobit.example"], f });

beforeAll(async () => {
  const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  staff = { kind: "user", userId: o.id };
  unit = (await query<{ id: number }>("SELECT id FROM core.units WHERE mgmt_no = 'ZB-2609-0118'"))[0].id;
  me = (await findCustomer(await customerTokenForTest(o.id, unit, "dummy.one@example.com")))!.customerId;
  other = (await findCustomer(await customerTokenForTest(o.id, unit, "dummy.two@example.com")))!.customerId;
  // まねた Gmail の鍵を、このファイルの config で作り直す
  await saveGmailConnection(o.id, config, "RT", "support@zerobit.example", true);
  process.env.ZB_PUBLIC_URL = "https://app.dummy.test";
});
afterAll(async () => {
  delete process.env.ZB_PUBLIC_URL;
  await endPiiPool();
  await getPool().end();
});

describe("製品のページからのお問い合わせ", () => {
  it("空・長すぎる文は断る。知らせるメールには、本文も製品シリアルも入れない", () => {
    expect(parseInquiry("  \n ")).toBeNull();
    expect(parseInquiry("あ".repeat(INQUIRY_LIMITS.chars + 1))).toBeNull();
    expect(parseInquiry("a\u0000b\r\nc")).toBe("ab\nc");
    expect(noticeMail("Zero-Craft", "https://app.dummy.test/r/ZB-2609-0118").body).toContain("https://app.dummy.test/r/ZB-2609-0118\n");
  });

  it("受信箱に入り、下書きのあいだはお客様に見えず、承認して送るとページに出てメールで知らせる", async () => {
    const r = await postInquiry(me, unit, "電源が入りません。");
    expect(r.ok).toBe(true);
    const id = r.conversationId!;
    expect((await inboxCounts()).needsReply.page).toBe(1);
    expect((await listInbox({ channel: "page", mailbox: null, spam: false }))[0]).toMatchObject({ id, name: "dummy.one@example.com", mgmtNo: "ZB-2609-0118", preview: "電源が入りません。" });
    await saveReplyDraft(staff, id, "電源ケーブルをご確認ください。");
    expect((await myInquiry(me, unit)).map((m) => m.text)).toEqual(["電源が入りません。"]);

    expect(await sendReply({ kind: "system" } as never, id, deps())).toMatchObject({ ok: false });
    expect(await sendReply(staff, id, deps())).toEqual({ ok: true, message: "お客様のページに出し、メールでお知らせしました。" });
    expect((await myInquiry(me, unit)).map((m) => [m.mine, m.text])).toEqual([[true, "電源が入りません。"], [false, "電源ケーブルをご確認ください。"]]);
    expect(await getConversation(id)).toMatchObject({ status: "waiting_customer", draft: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain("To: dummy.one@example.com");
    const body = Buffer.from(sent[0].split("\r\n\r\n")[1], "base64").toString("utf8");
    expect(body).toContain("https://app.dummy.test/r/ZB-2609-0118");
    expect(body).not.toContain("電源");
    expect(await sendReply(staff, id, deps())).toMatchObject({ ok: false }); // 2回押しても、1回だけ
    expect(sent).toHaveLength(1);
  });

  it("続きは同じ会話に入り、返信待ちに戻る。知らせるメールが送れなくても、返信はページに出る", async () => {
    const r = await postInquiry(me, unit, "直りませんでした。");
    expect(await getConversation(r.conversationId!)).toMatchObject({ status: "needs_reply", messages: [{}, {}, {}] });
    await saveReplyDraft(staff, r.conversationId!, "確認してご連絡します。");
    sendStatus = 500;
    expect(await sendReply(staff, r.conversationId!, deps())).toMatchObject({ ok: true, message: expect.stringContaining("送れませんでした") });
    sendStatus = 200;
    expect((await myInquiry(me, unit)).at(-1)?.text).toBe("確認してご連絡します。");
  });

  it("同じ個体でも、ほかの人のやり取りは見えない。本文は暗号化して置く", async () => {
    expect(await myInquiry(other, unit)).toEqual([]);
    expect(await inquiryUnitId(me, "zb-2609-0118")).toBe(unit); // お知らせのメールから開ける
    expect(await inquiryUnitId(other, "ZB-2609-0118")).toBeNull();
    const r = await postInquiry(other, unit, "譲り受けました。");
    expect((await myInquiry(other, unit)).map((m) => m.text)).toEqual(["譲り受けました。"]);
    expect((await myInquiry(me, unit)).some((m) => m.text.includes("譲り受け"))).toBe(false);
    const [b] = await piiQuery<{ body_enc: Buffer }>(`SELECT b.body_enc FROM pii.message_bodies b JOIN core.messages m ON m.id = b.message_id WHERE m.conversation_id = $1`, [r.conversationId]);
    expect(b.body_enc.toString("utf8")).not.toContain("譲り受け");
    // 人が迷惑メールにした会話は、続きが届いても受信箱に戻さない
    await setConversationStatus(staff, r.conversationId!, "spam");
    await postInquiry(other, unit, "もう一度");
    expect((await getConversation(r.conversationId!))?.status).toBe("spam");
  });

  it("1日に送れる数に上限がある", async () => {
    for (let i = 0; i < INQUIRY_LIMITS.perDay; i++) await postInquiry(me, unit, `テスト ${i}`);
    expect(await postInquiry(me, unit, "上限のあと")).toMatchObject({ ok: false, message: expect.stringContaining("今日は") });
  });
});

describe("注文の進み具合のページからのお問い合わせ", () => {
  it("注文のアドレスを確かめた方だけが書け、返信は注文のページのリンクで知らせる。製品のページの会話とは混ざらない", async () => {
    const [sku] = await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'");
    const order = ((await createDirectOrder(staff.userId, { orderNo: "IQ-1", orderedAt: new Date(), shipBy: null, skuId: sku.id, qty: 1, totalAmount: 1000, note: null })) as { id: number }).id;
    await confirmDirectOrder(staff.userId, order);
    await saveOrderEmail(staff.userId, order, "dummy.buyer@example.com");
    const contact = (await getOrderContact(order))!;
    // 確認コードは注文の番号で数える
    expect(await requestCode({ orderId: order }, contact.email, { ...deps(), code: "654321" })).toEqual({ ok: true });
    expect(Buffer.from(sent.at(-1)!.split("\r\n\r\n")[1], "base64").toString("utf8")).toContain("ご注文のページで使う確認コードです");
    const login = await verifyCode(contact.email, "654321", true);
    expect(login).toMatchObject({ ok: true, customerId: contact.customerId });

    const r = await postInquiry(contact.customerId, { orderId: order }, "いつ届きますか。");
    expect((await postInquiry(contact.customerId, { orderId: order }, "追加です。")).conversationId).toBe(r.conversationId);
    const about = { orderId: order };
    expect(await getConversation(r.conversationId!)).toMatchObject({ channel: "page", unit: null, order: { id: order, direct: true, orderNo: "IQ-1" } });
    expect((await listInbox({ channel: "page", mailbox: null, spam: false })).find((x) => x.id === r.conversationId)).toMatchObject({ orderNo: "IQ-1", mgmtNo: null });
    expect(await myInquiry(me, about)).toEqual([]);
    expect(await myInquiry(contact.customerId, unit)).toEqual([]);

    await saveReplyDraft(staff, r.conversationId!, "来週の予定です。");
    expect((await myInquiry(contact.customerId, about)).map((m) => m.mine)).toEqual([true, true]);
    expect(await sendReply(staff, r.conversationId!, deps())).toEqual({ ok: true, message: "お客様のページに出し、メールでお知らせしました。" });
    expect((await myInquiry(contact.customerId, about)).at(-1)).toMatchObject({ mine: false, text: "来週の予定です。" });
    const body = Buffer.from(sent.at(-1)!.split("\r\n\r\n")[1], "base64").toString("utf8");
    expect(body).toContain(`https://app.dummy.test/r/order#k=${contact.token}`);
    expect(body).not.toContain("来週の予定");

    // 注文のアドレスを別の方に直したら、前の方の会話への返信に、新しいリンクを付けて送らない
    await saveOrderEmail(staff.userId, order, "dummy.fixed@example.com");
    const n = sent.length;
    await saveReplyDraft(staff, r.conversationId!, "もう1つ。");
    expect(await sendReply(staff, r.conversationId!, deps())).toMatchObject({ ok: true, message: expect.stringContaining("メールは送れませんでした") });
    expect(sent).toHaveLength(n);
  });
});
