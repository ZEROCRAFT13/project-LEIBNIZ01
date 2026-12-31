import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { lineConfigFromEnv, lineCounterpart, lineSignatureOk, lineUserIdOf, parseLineEvents } from "@/lib/line/calc";

const U = `U${"a".repeat(32)}`;
const base = { mode: "active", timestamp: 1_790_000_000_000, source: { type: "user", userId: U }, replyToken: "dummy-reply-token", deliveryContext: { isRedelivery: false } };
const parse = (...events: unknown[]) => parseLineEvents(JSON.stringify({ destination: U, events }));

describe("LINE の知らせ", () => {
  it("シークレットとトークンの両方がそろったときだけ動かす", () => {
    const ok = { LINE_CHANNEL_SECRET: "0".repeat(32), LINE_CHANNEL_TOKEN: "t".repeat(60) };
    expect(lineConfigFromEnv(ok)).toEqual({ secret: "0".repeat(32), token: "t".repeat(60) });
    expect(lineConfigFromEnv({ ...ok, LINE_CHANNEL_SECRET: "" })).toBeNull();
    expect(lineConfigFromEnv({ ...ok, LINE_CHANNEL_TOKEN: "短い" })).toBeNull();
  });

  it("署名は、届いたままの本文と鍵が合うときだけ通す", () => {
    const body = Buffer.from('{"events":[]}');
    const sig = createHmac("sha256", "k").update(body).digest("base64");
    expect(lineSignatureOk("k", body, sig)).toBe(true);
    expect(lineSignatureOk("k", Buffer.from('{"events": []}'), sig)).toBe(false);
    expect(lineSignatureOk("x", body, sig)).toBe(false);
    expect(lineSignatureOk("k", body, null)).toBe(false);
    expect(lineSignatureOk("k", body, "AA==")).toBe(false);
  });

  it("1対1のメッセージと取り消しだけを読み、写真などは届いたことだけを残す", () => {
    expect(parse()).toEqual([]);
    expect(parseLineEvents("こわれた")).toBeNull();
    const r = parse(
      { ...base, type: "message", message: { type: "text", id: "1", text: "こんにちは" } },
      { ...base, type: "message", message: { type: "image", id: "2" }, deliveryContext: { isRedelivery: true } },
      { ...base, type: "unsend", unsend: { messageId: "1" } },
      { ...base, type: "follow" },
      { ...base, type: "message", message: { type: "text", id: "3", text: "グループ" }, source: { type: "group", groupId: "C1", userId: U } },
      { ...base, type: "message", message: { type: "text", id: "../4", text: "x" } },
      null,
    )!;
    expect(r).toHaveLength(3);
    expect(r[0]).toMatchObject({ kind: "message", userId: U, messageId: "1", text: "こんにちは", replyToken: "dummy-reply-token" });
    expect(r[1]).toMatchObject({ messageId: "2", replyToken: null, text: expect.stringContaining("写真が届きました") });
    expect(r[2]).toEqual({ kind: "unsend", userId: U, messageId: "1" });
  });

  it("相手の形から、送り先を取り出せる（名前に < > があっても）", () => {
    expect(lineUserIdOf(lineCounterpart("<ダミー>", U))).toBe(U);
    expect(lineUserIdOf(lineCounterpart(null, U))).toBe(U);
    expect(lineUserIdOf("ダミー <a@example.com>")).toBeNull();
  });
});
