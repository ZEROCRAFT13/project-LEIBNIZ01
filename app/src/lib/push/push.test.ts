// スマホへの知らせ（テスト用 DB。宛先・鍵は作ったダミー。送り先はまねる）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countMySubscriptions, pushUrgentTasks, removeSubscription, saveSubscription, sendTestPush, type Sender } from "@/lib/push/push";
import { getPool, query, withActor } from "@/lib/db";
import { createTask } from "@/lib/tasks";

let owner = 0;
const stamp = String(Date.now()).slice(-8);
const sub = (n: string) => ({ endpoint: `https://push.example.test/${stamp}-${n}`, keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } });
const sent: { endpoint: string; payload: string }[] = [];
const sender =
  (status: (endpoint: string, payload: string) => number): Sender =>
  async (s, payload) => {
    sent.push({ endpoint: s.endpoint, payload });
    return status(s.endpoint, payload);
  };

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("スマホへの知らせ", () => {
  it("本人が端末を登録・やめる（監査ログに鍵の値を残さないことは db/tests で確かめる）", async () => {
    const before = await countMySubscriptions(owner);
    expect(await saveSubscription(owner, sub("a"), "テストの端末")).toMatchObject({ ok: true });
    expect(await saveSubscription(owner, sub("b"), null)).toMatchObject({ ok: true });
    expect(await saveSubscription(owner, { endpoint: "http://x" }, null)).toMatchObject({ ok: false });
    expect(await countMySubscriptions(owner)).toBe(before + 2);
    expect(await removeSubscription(owner, sub("b").endpoint)).toMatchObject({ ok: true });
    expect(await countMySubscriptions(owner)).toBe(before + 1);
  });

  it("至急の ToDo（セール）を一度だけ知らせる。題名だけを送り、使えない宛先は消す", async () => {
    expect(await saveSubscription(owner, sub("gone"), null)).toMatchObject({ ok: true });
    const taskId = await withActor({ kind: "system" }, (c) =>
      createTask(c, { kind: "system" }, { title: "【至急】テスト セール：予算を戻す案を承認", roleCode: "ceo", sourceKind: "system", sourceRef: `ads-sale:9${stamp}:down`, dueAt: new Date() }),
    );
    await withActor({ kind: "system" }, (c) =>
      createTask(c, { kind: "system" }, { title: "ふつうの ToDo", roleCode: "ceo", sourceKind: "system", sourceRef: `other:${stamp}` }),
    );
    sent.length = 0;
    // 「使えない宛先」はこのテストの ToDo を送ったときだけ 410 にする（ほかのテストのセールの ToDo が先に送られても消えないように）
    const r = await pushUrgentTasks(sender((e, payload) => (e.endsWith("-gone") && payload.includes("テスト セール：予算を戻す") ? 410 : 201)));
    expect(r.tasks).toBeGreaterThanOrEqual(1);
    const mine = sent.filter((x) => x.endpoint.includes(stamp) && x.payload.includes("テスト セール：予算を戻す")); // ほかのテストのセールの ToDo も送られる
    expect(mine.map((x) => x.endpoint.split("-").pop()).sort()).toEqual(["a", "gone"]);
    expect(JSON.parse(mine[0].payload)).toEqual({ title: "ZERO-BIT", body: "【至急】テスト セール：予算を戻す案を承認", url: "/ads" });
    expect(sent.some((x) => x.payload.includes("ふつうの ToDo"))).toBe(false);
    expect(await query(`SELECT count(*)::int AS n FROM core.push_subscriptions WHERE endpoint = $1`, [sub("gone").endpoint])).toEqual([{ n: 0 }]);
    expect(await query(`SELECT devices, delivered FROM core.push_deliveries WHERE task_id = $1`, [taskId])).toEqual([{ devices: 2, delivered: 1 }]);
    sent.length = 0;
    await pushUrgentTasks(sender(() => 201));
    expect(sent.filter((x) => x.payload.includes("テスト セール"))).toEqual([]); // 二度は送らない
  });

  it("試しに送る。鍵がない環境では送らない", async () => {
    sent.length = 0;
    expect(await sendTestPush(owner, sender(() => 201))).toMatchObject({ ok: true });
    expect(sent.some((x) => x.endpoint.includes(stamp))).toBe(true);
    expect(await sendTestPush(owner, null)).toMatchObject({ ok: false, message: expect.stringContaining("鍵") });
  });
});
