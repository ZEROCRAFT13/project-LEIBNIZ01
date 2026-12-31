// 修理の受付から返送まで（テスト用 DB。お客様はすべて作ったダミー）
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";
import { eraseCustomerOf } from "@/lib/pii/customer-erase";
import { findCustomer } from "@/lib/pii/customer-login";
import { endPiiPool } from "@/lib/pii/db";
import { postInquiry } from "@/lib/pii/page-inquiry";
import { sendRepairNotice } from "@/lib/pii/repair-notice";
import { customerTokenForTest } from "@/lib/pii/test-login";
import { customerStatus, parseAmount, repairNotice, repairSteps, type RepairState } from "@/lib/repair-calc";
import { answerEstimate, cancelMyRepair, checkStalledRepairs, createRepair, myRepair, repairRefusal, requestRepair, stepRepair } from "@/lib/repairs";

const NO = "ZB-2609-0102"; // 前の修理は返送済み
let staff: { kind: "user"; userId: number };
let worker = 0;
let unit = 0;
let me = 0;
let other = 0;
let cv = 0;
const ticket = async () => (await query<{ id: number; status: string }>(`SELECT id, status FROM core.repair_tickets WHERE unit_id = $1 ORDER BY id DESC LIMIT 1`, [unit]))[0];
const unitStatus = async () => (await query<{ s: string }>(`SELECT status AS s FROM core.units WHERE id = $1`, [unit]))[0].s;
const todos = async () => (await query<{ ref: string }>(`SELECT source_ref AS ref FROM core.tasks WHERE source_ref LIKE 'repair%' AND status = 'todo' ORDER BY 1`)).map((t) => t.ref.split(":")[0]);
const go = async (step: Parameters<typeof stepRepair>[2], i = {}) => (await stepRepair(staff, (await ticket()).id, step, i)).ok;

beforeAll(async () => {
  const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
  staff = { kind: "user", userId: o.id };
  worker = (await query<{ id: number }>("SELECT id FROM core.users WHERE id <> $1 AND active LIMIT 1", [o.id]))[0].id;
  unit = (await query<{ id: number }>("SELECT id FROM core.units WHERE mgmt_no = $1", [NO]))[0].id;
  me = (await findCustomer(await customerTokenForTest(o.id, unit, "dummy.one@example.com")))!.customerId;
  other = (await findCustomer(await customerTokenForTest(o.id, unit, "dummy.two@example.com")))!.customerId;
  cv = (await postInquiry(me, unit, "電源が入りません。")).conversationId!;
});
afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("修理の決まり", () => {
  const s = (o: Partial<RepairState>): RepairState => ({ status: "received", coverage: null, approved: false, declined: false, paid: false, ...o });
  it("有償は、同意と入金の確認がそろうまで修理を始められない。届いたあとは取り消せない", () => {
    expect(repairSteps(s({ status: "awaiting_reply", coverage: "paid" }))).not.toContain("start");
    expect(repairSteps(s({ status: "awaiting_reply", coverage: "paid", approved: true }))).toEqual(["payment"]);
    expect(repairSteps(s({ status: "awaiting_reply", coverage: "paid", approved: true, paid: true }))).toEqual(["start"]);
    expect(repairSteps(s({ status: "diagnosing" }))).not.toContain("cancel");
    expect(repairSteps(s({ status: "returned" }))).toEqual([]);
  });
  it("金額は、円の整数だけを受ける", () => {
    expect(["11,000円", "１１０００", "¥11000"].map(parseAmount)).toEqual([11000, 11000, 11000]);
    expect(["0", "-1", "1.5", "", "abc", null].map(parseAmount)).toEqual([null, null, null, null, null, null]);
  });
  it("知らせるメールには、状況とページのアドレスだけを入れる", () => {
    const m = repairNotice("Zero-Craft", "https://app.dummy.test/r/ZB-2609-0102", customerStatus(s({ status: "awaiting_reply" })).title);
    expect(m.body).toContain("いまの状況：お見積もりをご確認ください");
    expect(m.body).toContain("https://app.dummy.test/r/ZB-2609-0102\n");
  });
});

describe("修理の受付から返送まで", () => {
  it("お客様が申し込むと ToDo ができ、ほかの人には見えない。同じ製品は1件だけ", async () => {
    expect(await repairRefusal(me, unit)).toBeNull();
    expect((await requestRepair(me, unit, "でたらめ", cv)).ok).toBe(false);
    expect((await requestRepair(me, unit, "電源が入らない", cv)).ok).toBe(true);
    expect((await requestRepair(me, unit, "電源が入らない", cv)).ok).toBe(false);
    expect(await repairRefusal(me, unit)).toContain("もう受け付けています");
    expect(await repairRefusal(other, unit)).not.toContain("受け付けています");
    expect(await myRepair(me, unit)).toMatchObject({ status: "received", coverage: null, symptom: "電源が入らない" });
    expect(await myRepair(other, unit)).toBeNull();
    expect((await cancelMyRepair(other, unit)).ok).toBe(false);
    expect(await todos()).toEqual(["repair"]);
    expect((await eraseCustomerOf(staff, cv)).message).toContain("修理が進んでいます");
  });

  it("有償：受付 → 到着 → 見積 → 同意 → 入金 → 修理 → 検品 → 返送。個体の状態は元に戻る", async () => {
    const before = await unitStatus();
    expect(await go("arrive", { code: NO })).toBe(false); // 順番を飛ばせない
    expect(await go("accept", { coverage: "paid", instructions: "" })).toBe(false);
    expect(await go("accept", { coverage: "paid", instructions: "ダミーの送り先" })).toBe(true);
    expect(await todos()).toEqual([]);
    expect(await query(`SELECT status FROM core.conversations WHERE id = $1`, [cv])).toEqual([{ status: "waiting_customer" }]); // 返信待ちに残さない
    expect(await go("arrive", { code: "ZB-2609-0118" })).toBe(false); // ちがう本体
    expect(await go("arrive", { code: NO })).toBe(true);
    expect(await unitStatus()).toBe("in_repair");
    expect((await cancelMyRepair(me, unit)).ok).toBe(false);
    expect(await go("start", { coverage: "paid" })).toBe(false);
    expect(await go("estimate", { amount: "11,000", detail: "電源の交換" })).toBe(true);
    expect((await answerEstimate(other, unit, true, 11000)).ok).toBe(false);
    expect(await go("estimate", { amount: "12000", detail: "電源の交換" })).toBe(true);
    expect((await answerEstimate(me, unit, true, 11000)).message).toContain("変わりました"); // 見ていた金額とちがう
    expect((await answerEstimate(me, unit, true, 12000)).ok).toBe(true);
    expect((await answerEstimate(me, unit, false, 12000)).ok).toBe(false);
    expect(await todos()).toEqual(["repair-reply"]);
    expect(await go("start")).toBe(false);
    expect(await go("payment")).toBe(true);
    expect(await go("start")).toBe(true);
    expect(await go("waitParts")).toBe(true);
    expect(await go("start")).toBe(true);
    expect(await go("finish", { result: "電源を交換しました。", repairedBy: staff.userId })).toBe(true);
    const ship = { inspectedBy: worker, carrier: "yamato", trackingNo: "0000-1111-2222" };
    expect(await go("ship", { ...ship, inspectedBy: staff.userId })).toBe(false); // 修理した人は検品できない
    expect(await go("ship", { ...ship, trackingNo: "abc" })).toBe(false);
    expect(await go("ship", ship)).toBe(true);
    expect(await unitStatus()).toBe(before);
    expect(await myRepair(me, unit)).toMatchObject({ status: "returned", amount: 12000, result: "電源を交換しました。", carrier: "yamato" });
  });

  it("知らせるメールは、人が進めたときだけ。送れない設定なら false", async () => {
    const none = { config: null, inboxAddresses: null };
    expect(await sendRepairNotice({ kind: "system" }, (await ticket()).id, none, "https://app.dummy.test")).toBe(false);
    expect(await sendRepairNotice(staff, (await ticket()).id, none, "https://app.dummy.test")).toBe(false);
    const config = gmailConfigFromEnv({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "cs", GMAIL_TOKEN_KEY: randomBytes(32).toString("base64"), AUTH_ALLOWED_DOMAIN: "zerobit.example" })!;
    await saveGmailConnection(staff.userId, config, "RT", "support@zerobit.example", true);
    const sent: string[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      if (String(url).includes("/messages/send")) sent.push(Buffer.from((JSON.parse(String(init?.body)) as { raw: string }).raw, "base64url").toString("utf8"));
      return new Response(JSON.stringify({ access_token: "AT", id: "5e00000000000001", sendAs: [{ sendAsEmail: "support@zerobit.example", verificationStatus: "accepted" }] }));
    }) as unknown as typeof fetch;
    const deps = { config, inboxAddresses: ["support@zerobit.example"], f };
    expect(await sendRepairNotice({ kind: "system" }, (await ticket()).id, deps, "https://app.dummy.test")).toBe(false);
    expect(sent).toHaveLength(0);
    expect(await sendRepairNotice(staff, (await ticket()).id, deps, "https://app.dummy.test")).toBe(true);
    expect(sent[0]).toContain("To: dummy.one@example.com");
    const body = Buffer.from(sent[0].split("\r\n\r\n")[1], "base64").toString("utf8");
    expect(body).toContain("いまの状況：お返ししました");
    expect(body).not.toMatch(/12000|0000-1111/); // 金額と送り状番号は入れない
  });

  it("見積を断られたら、修理をせずに返す。人が受けた修理は、登録した人だけに見える", async () => {
    expect((await createRepair(staff, "ZB-9999-9999", "異音")).ok).toBe(false);
    expect((await createRepair(staff, NO, "異音（電話で受けた）")).ok).toBe(true);
    expect(await go("accept", { coverage: "paid", instructions: "ダミーの送り先" })).toBe(true);
    expect(await go("arrive", { code: NO })).toBe(true);
    expect(await go("estimate", { amount: 5000, detail: "ファンの交換" })).toBe(true);
    expect(await go("decline", {})).toBe(false); // 何で確かめたかが要る
    expect(await go("decline", { note: "メールで確認" })).toBe(true);
    expect(await go("rework")).toBe(false);
    expect(await go("ship", { inspectedBy: staff.userId, carrier: "sagawa", trackingNo: "000011112222" })).toBe(true);
  });

  it("到着を長く待っていれば、ToDo で1回だけ知らせる。届く前なら、お客様が取り消せる", async () => {
    await requestRepair(me, unit, "その他", cv);
    await go("accept", { coverage: "warranty", instructions: "ダミーの送り先" });
    expect(await checkStalledRepairs()).toBe(0);
    await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.repair_tickets SET status_changed_at = now() - interval '11 days' WHERE status = 'awaiting_arrival'`));
    expect(await checkStalledRepairs()).toBe(1);
    expect(await checkStalledRepairs()).toBe(0);
    expect((await cancelMyRepair(me, unit)).ok).toBe(true);
    expect(await todos()).toEqual([]);
    expect((await ticket()).status).toBe("cancelled");
  });
});
