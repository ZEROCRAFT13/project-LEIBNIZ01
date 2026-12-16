// 返信メールの組み立て（DB・通信なし。アドレス・本文は作ったダミー）
import { describe, expect, it } from "vitest";
import { buildReplyMime, canSendAs, encodeHeaderWord, metadataHeaders, newMessageId, normalizeReplyBody, replySubject, replyTarget, threadHeaders } from "./reply-calc";

describe("返信メールの組み立て", () => {
  it("本文を整える：改行を LF に、行末の空白と前後の空行を取る。空・長すぎるものは null", () => {
    expect(normalizeReplyBody("\r\n\r\nテスト様\r\nお問い合わせありがとうございます。　 \r\n\r\n")).toBe("テスト様\nお問い合わせありがとうございます。");
    expect(normalizeReplyBody("  \n ")).toBeNull();
    expect(normalizeReplyBody("あ".repeat(10_001))).toBeNull();
    expect(normalizeReplyBody(123)).toBeNull();
  });
  it("件名には Re: を1つだけ。改行は入れない", () => {
    expect(replySubject("修理の相談")).toBe("Re: 修理の相談");
    expect(replySubject("Re: 修理の相談")).toBe("Re: 修理の相談");
    expect(replySubject("RE：注文について")).toBe("RE：注文について");
    expect(replySubject("")).toBe("Re: お問い合わせ");
    expect(replySubject("件名\r\nBcc: evil@example.jp")).toBe("Re: 件名 Bcc: evil@example.jp");
  });
  it("返信先：Reply-To があればそれ、なければ From", () => {
    expect(replyTarget({ from: "テスト 花子 <hanako.test@example.jp>", replyTo: "" })).toEqual({ name: "テスト 花子", address: "hanako.test@example.jp" });
    expect(replyTarget({ from: "a@example.jp", replyTo: "<reply.test@example.jp>" })?.address).toBe("reply.test@example.jp");
    expect(replyTarget({ from: "名前だけ", replyTo: "" })).toBeNull();
  });
  it("スレッドの見出し：形の合う Message-ID だけを使い、References は最後の10件まで", () => {
    expect(threadHeaders({ messageId: "<abc@mail.example.jp>", references: "<r1@x.jp> bad <r2@x.jp>" })).toEqual({
      inReplyTo: "<abc@mail.example.jp>",
      references: "<r1@x.jp> <r2@x.jp> <abc@mail.example.jp>",
    });
    expect(threadHeaders({ messageId: "<a b>\r\nBcc: x", references: "" })).toEqual({ inReplyTo: null, references: null });
  });
  it("日本語の件名は UTF-8 の base64 に。英数字だけならそのまま", () => {
    expect(encodeHeaderWord("Re: order")).toBe("Re: order");
    const enc = encodeHeaderWord("Re: " + "修理の相談".repeat(5));
    expect(enc).toMatch(/^=\?UTF-8\?B\?/);
    const decoded = enc
      .split("\r\n ")
      .map((w) => Buffer.from(w.replace(/^=\?UTF-8\?B\?|\?=$/g, ""), "base64").toString("utf8"))
      .join("");
    expect(decoded).toBe("Re: " + "修理の相談".repeat(5));
  });
  it("MIME：差出人・あて先・Message-ID・スレッドの見出し・本文（base64）。形のおかしいアドレスは断る", () => {
    const raw = buildReplyMime({
      from: "support@zerobit.example",
      to: "dummybuyer01@marketplace.amazon.co.jp",
      subject: "Re: 注文について",
      messageId: newMessageId("zerobit.example", "abc123", new Date("2026-12-16T05:00:00Z")),
      inReplyTo: "<in@mail.example.jp>",
      references: "<in@mail.example.jp>",
      date: new Date("2026-12-16T05:00:00Z"),
      body: "テスト様\nありがとうございます。",
    });
    const [head, body] = raw.split("\r\n\r\n");
    expect(head).toContain("From: support@zerobit.example\r\nTo: dummybuyer01@marketplace.amazon.co.jp\r\n");
    expect(head).toContain("Message-ID: <zb.mxpnvvk0.abc123@zerobit.example>");
    expect(head).toContain("In-Reply-To: <in@mail.example.jp>");
    expect(head).toContain("Date: Wed, 16 Dec 2026 05:00:00 +0000");
    expect(Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8")).toBe("テスト様\r\nありがとうございます。");
    expect(() => buildReplyMime({ from: "support@zerobit.example", to: "x\r\nBcc: y@z.jp", subject: "s", messageId: "<a.b.c@zerobit.example>", inReplyTo: null, references: null, date: new Date(), body: "b" })).toThrow();
  });
  it("Gmail の送信元に、そのアドレスがあるか（確認済み・メインのものだけ）", () => {
    const list = { sendAs: [{ sendAsEmail: "info@zerobit.example", isPrimary: true }, { sendAsEmail: "support@zerobit.example", verificationStatus: "accepted" }, { sendAsEmail: "sales@zerobit.example", verificationStatus: "pending" }] };
    expect(canSendAs(list, "support@zerobit.example")).toBe(true);
    expect(canSendAs(list, "INFO@zerobit.example")).toBe(true);
    expect(canSendAs(list, "sales@zerobit.example")).toBe(false);
    expect(canSendAs(null, "info@zerobit.example")).toBe(false);
  });
  it("届いたメールのヘッダーを読む（改行は消す）", () => {
    expect(metadataHeaders({ payload: { headers: [{ name: "From", value: "a@example.jp" }, { name: "Message-ID", value: "<m@x.jp>\r\n" }, { name: "Reply-To", value: "r@example.jp" }] } })).toEqual({
      from: "a@example.jp", replyTo: "r@example.jp", messageId: "<m@x.jp>", references: "",
    });
  });
});

describe("署名", async () => {
  const { checkSignature, withSignature } = await import("./reply-calc");
  it("署名を付ける。もう付いていれば付けない。空なら付けない", () => {
    expect(withSignature("本文です。", "――\nテスト店")).toBe("本文です。\n\n――\nテスト店");
    expect(withSignature("本文です。\n\n――\nテスト店\n", "――\nテスト店")).toBe("本文です。\n\n――\nテスト店\n");
    expect(withSignature("本文です。", "  ")).toBe("本文です。");
  });
  it("Amazon 用には URL・メールアドレス・電話番号を書けない。500文字まで", () => {
    expect(checkSignature("――\nテスト店\nsupport@example.jp", "gmail")).toEqual({ ok: true, value: "――\nテスト店\nsupport@example.jp" });
    expect(checkSignature("テスト店 support@example.jp", "amazon")).toMatchObject({ ok: false });
    expect(checkSignature("テスト店 https://example.jp", "amazon")).toMatchObject({ ok: false });
    expect(checkSignature("テスト店 03-1234-5678", "amazon")).toMatchObject({ ok: false });
    expect(checkSignature("――\nテスト店 サポート", "amazon")).toMatchObject({ ok: true });
    expect(checkSignature("あ".repeat(501), "gmail")).toMatchObject({ ok: false });
    expect(checkSignature("", "gmail")).toEqual({ ok: true, value: "" });
  });
});
