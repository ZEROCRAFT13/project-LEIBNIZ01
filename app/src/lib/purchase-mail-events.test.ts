// 発送・配達のメールで仕入れの状態を進める（テスト用 DB。Google と Gmail はまねる。メールはダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { disconnectGmail, saveGmailConnection } from "@/lib/gmail/connection";
import { importPurchaseMails, listGmailLog } from "@/lib/gmail/import";
import { applyWaitingMailEvents, listMailEvents } from "@/lib/purchase-mail-events";
import { createPurchase, findArrival, getPurchase } from "@/lib/purchasing";
import { amazonDeliveredMail, dosparaShippedMail, sofmapOrderMail } from "@/test/mail-fixtures";

const config = gmailConfigFromEnv({
  GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "cs",
  GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"),
  AUTH_ALLOWED_DOMAIN: "zerobit.example",
})!;

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const RECEIVED = "1764900000000"; // メールを受け取った時刻
const mail = (id: string, text: string) => ({ id, internalDate: RECEIVED, payload: { mimeType: "text/plain", body: { data: b64(text) } } });
const mails: Record<string, unknown> = {
  "18c0000000003001": mail("18c0000000003001", dosparaShippedMail({ orderNo: "EC0000003001", tracking: ["111100003001", "111100003002"] })),
  "18c0000000003002": mail("18c0000000003002", amazonDeliveredMail({ orderNo: "249-0000301-0000301" })),
  "18c0000000003003": mail("18c0000000003003", dosparaShippedMail({ orderNo: "EC0000003003", tracking: ["12-34"] })),
  "18c0000000003004": mail("18c0000000003004", dosparaShippedMail({ orderNo: "EC0000003001", tracking: ["111100003001"] })), // 同じ知らせの再送
  // 形の変わった（読めない）コジマの注文のメール
  "18c0000000003005": mail("18c0000000003005", "【コジマネット】ご注文ありがとうございます\n新しい形の注文書\n注文No: 2026000003005"),
  // 注文日が本文にないソフマップの注文のメール
  "18c0000000003006": mail("18c0000000003006", sofmapOrderMail({ orderNo: "000003006" })),
};
const fakeGoogle = (async (input: string | URL) => {
  const url = new URL(String(input));
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "AT" });
  if (url.pathname.endsWith("/messages")) return json({ messages: Object.keys(mails).map((id) => ({ id, threadId: id })) });
  const id = url.pathname.split("/").pop()!;
  return json(mails[id] ?? {}, mails[id] ? 200 : 404);
}) as unknown as typeof fetch;

let owner: number;
let dospara: number;
let joshin: number;
let amazon: number;
let nvme: number;

const purchase = (supplierId: number, orderNo: string) =>
  createPurchase(owner, {
    supplierId,
    orderNo,
    orderedOn: "2025-03-03", // ほかのテスト（明細の照合など）の候補に入らない日
    paymentMethod: "card",
    lines: [{ partModelId: nvme, description: "", qty: 2, unitPrice: 12980 }],
    total: 25960,
    tax: 2360,
  });

beforeAll(async () => {
  const id = async (sql: string) => (await query<{ id: number }>(sql))[0].id;
  owner = await id("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  dospara = await id("SELECT id FROM core.suppliers WHERE name = 'ドスパラ'");
  joshin = await id("SELECT id FROM core.suppliers WHERE name = 'Joshin'");
  amazon = await id("SELECT id FROM core.suppliers WHERE name = 'Amazon'");
  nvme = await id("SELECT id FROM core.part_models WHERE model_no = 'NV4-1TB'");
  await saveGmailConnection(owner, config, "1//RT-dummy", "shiire@zerobit.example");
});
afterAll(async () => {
  await disconnectGmail(owner);
  await getPool().end();
});

describe("発送・配達のメールで仕入れの状態を進める", () => {
  let p1: number;

  it("発送のお知らせで追跡番号を登録して輸送中に。仕入れがまだなければ待つ。読めない発送のメールは「読めない」", async () => {
    p1 = await purchase(dospara, "EC0000003001");
    const r = await importPurchaseMails(config, { kind: "system" }, "scheduled", 3, fakeGoogle);
    expect(r).toEqual({ ok: true, summary: { listed: 6, read: 6, drafts: 1, shipping: 3, notOrder: 0, duplicate: 0, errors: 2 } });

    const p = await getPurchase(p1);
    expect(p?.status).toBe("in_transit");
    const sh = await query<{ carrier: string; tracking_no: string }>(
      `SELECT carrier, tracking_no FROM core.purchase_shipments WHERE purchase_id = $1 ORDER BY tracking_no`,
      [p1],
    );
    expect(sh).toEqual([
      { carrier: "yamato", tracking_no: "111100003001" },
      { carrier: "yamato", tracking_no: "111100003002" },
    ]);

    // このテストのメールの知らせだけ（ほかのテストの知らせが混ざらないように）
    const events = (await listMailEvents()).filter((e) => /^(249-0000301-|EC00000030)/.test(e.orderNo));
    expect(events.map((e) => [e.orderNo, e.trackingNo, e.status, e.note]).sort()).toEqual([
      ["249-0000301-0000301", null, "waiting", null],
      ["EC0000003001", "111100003001", "applied", null],
      ["EC0000003001", "111100003001", "applied", "この追跡番号は、もう登録されていました。"],
      ["EC0000003001", "111100003002", "applied", null],
    ]);
    const log = await listGmailLog();
    expect(log.find((l) => l.messageId === "18c0000000003003")).toMatchObject({
      result: "error",
      detail: "ドスパラの発送のメール：注文 EC0000003003 の追跡番号が読み取れませんでした。",
    });
    expect(log.find((l) => l.messageId === "18c0000000003001")).toMatchObject({ result: "shipping", detail: "ドスパラ：発送の知らせ（2個口）" });
  });

  it("ショップのメールなのに読めなければ「読めない」にして、ToDo（代表）で知らせる（形が変わったかもしれない）", async () => {
    const log = await listGmailLog();
    expect(log.find((l) => l.messageId === "18c0000000003005")).toMatchObject({
      result: "error",
      detail: "コジマネットの注文・発送のメールらしいが読めない（メールの形が変わったかもしれない）",
    });
    const [t] = await query<{ status: string; role_code: string; description: string }>(
      `SELECT status, role_code, description FROM core.tasks WHERE source_ref = 'gmail:unreadable' ORDER BY id DESC LIMIT 1`,
    );
    expect(t).toMatchObject({ status: "todo", role_code: "ceo" });
    expect(t.description).toContain("コジマネット"); // ほかのテストが同時に出した ToDo とまとまることがある
  });

  it("本文に注文日がないメールは、受け取った日（日本時間）を注文日にして知らせる", async () => {
    const [d] = await query<{ ordered_on: string; issues: string[] }>(
      `SELECT ordered_on::text, issues FROM core.purchase_drafts WHERE supplier_order_no = '000003006'`,
    );
    expect(d.ordered_on).toBe("2025-12-05");
    expect(d.issues).toContain("注文日はメールを受け取った日（2025-12-05）にしました。ちがっていたら直してください。");
    expect(d.issues).not.toContain("注文日が読み取れませんでした。");
  });

  it("届いた荷物の送り状を読むと、その仕入れが開く", async () => {
    expect(await findArrival(owner, "1111-0000-3002")).toMatchObject({ kind: "shipment", purchaseId: p1 });
  });

  it("待っていた配達済みの知らせは、仕入れを登録したときに反映する（到着済み。時刻はメールの時刻）", async () => {
    const p2 = await purchase(amazon, "249-0000301-0000301");
    const p = await getPurchase(p2);
    expect(p?.status).toBe("arrived");
    expect(p?.arrivedAt?.getTime()).toBe(Number(RECEIVED));
    const [e] = (await listMailEvents()).filter((x) => x.orderNo === "249-0000301-0000301");
    expect(e).toMatchObject({ status: "applied", purchaseId: p2 });
  });

  it("同じ注文番号の仕入れが2つあれば仕入先で見分ける。見分けられなければ飛ばす。60日たっても見つからなければ飛ばす", async () => {
    await purchase(joshin, "EC0000003010");
    const mine = await purchase(dospara, "EC0000003010");
    const [{ id: gid }] = await query<{ id: string }>(`SELECT message_id AS id FROM core.gmail_messages WHERE message_id = '18c0000000003001'`);
    const add = (supplier: string, orderNo: string, tracking: string) =>
      withActor({ kind: "system" }, (c) =>
        c.query(
          `INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at)
           VALUES ($1, 'dospara', $2, $3, 'shipped', 'yamato', $4, now())`,
          [gid, supplier, orderNo, tracking],
        ),
      );
    await add("ドスパラ", "EC0000003010", "111100003010");
    await add("ツクモ", "EC0000003010", "111100003011");
    await add("ドスパラ", "EC0000003099", "111100003099");
    await withActor({ kind: "system" }, (c) =>
      c.query(`UPDATE core.purchase_mail_events SET created_at = now() - interval '61 days' WHERE order_no = 'EC0000003099'`),
    );
    expect(await withActor({ kind: "system" }, (c) => applyWaitingMailEvents(c))).toEqual({ applied: 1, skipped: 2 });

    const events = await listMailEvents();
    expect(events.find((e) => e.trackingNo === "111100003010")).toMatchObject({ status: "applied", purchaseId: mine });
    expect(events.find((e) => e.trackingNo === "111100003011")).toMatchObject({ status: "skipped", purchaseId: null });
    expect(events.find((e) => e.trackingNo === "111100003099")?.note).toContain("60日たっても");
  });

  it("もう一度読んでも、同じメールは読まない", async () => {
    const r = await importPurchaseMails(config, { kind: "system" }, "scheduled", 3, fakeGoogle);
    expect(r).toMatchObject({ ok: true, summary: { listed: 6, read: 0 } });
  });
});
