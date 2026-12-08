// Gmail のメールから本文の文字を取り出す（ダミーのメール）
import { describe, expect, it } from "vitest";
import { decodeBody, extractMailText, htmlToText } from "@/lib/gmail/mime";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const TEXT = "【ご注文番号】EC0000000123\n合計 12,980円";

describe("本文の文字コード", () => {
  it("ISO-2022-JP・Shift_JIS・UTF-8 を読む", () => {
    expect(decodeBody("GyRCIVokNENtSjhIVjlmIVsbKEJFQzAwMDAwMDAxMjMKGyRCOWc3VxsoQiAxMiw5ODAbJEIxXxsoQg", "iso-2022-jp")).toBe(TEXT);
    expect(decodeBody("gXmCspKNlbaU1I2GgXpFQzAwMDAwMDAxMjMKjYeMdiAxMiw5ODCJfg", "shift_jis")).toBe(TEXT);
    expect(decodeBody(b64(TEXT), "utf-8")).toBe(TEXT);
    expect(decodeBody(b64(TEXT), "x-unknown-charset")).toBe(TEXT); // 知らない文字コードは UTF-8 で
  });
});

describe("HTML を文字に", () => {
  it("改行・表のセル・文字参照を残し、style や script は捨てる", () => {
    const html =
      "<html><head><style>p{color:red}</style></head><body><p>ご注文ありがとうございます</p>" +
      "<table><tr><td>商品</td><td>1TB&nbsp;SSD</td></tr><tr><td>小計</td><td>&yen;12,980</td></tr></table>" +
      "注文番号：<b>249-0000000-0000001</b><br>&#x5408;&#35336;&amp;送料<script>alert(1)</script></body></html>";
    expect(htmlToText(html)).toBe("ご注文ありがとうございます\n商品 1TB SSD\n小計 ¥12,980\n\n注文番号：249-0000000-0000001\n合計&送料");
  });
});

describe("メールの本文", () => {
  it("text/plain があればそれを使い、添付ファイルは見ない", () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/plain", headers: [{ name: "Content-Type", value: 'text/plain; charset="ISO-2022-JP"' }], body: { data: "GyRCIVokNENtSjhIVjlmIVsbKEJFQzAwMDAwMDAxMjMKGyRCOWc3VxsoQiAxMiw5ODAbJEIxXxsoQg" } },
            { mimeType: "text/html", body: { data: b64("<p>HTML</p>") } },
          ],
        },
        { mimeType: "application/pdf", filename: "receipt.pdf", body: { attachmentId: "x", size: 100 } },
      ],
    };
    expect(extractMailText(payload)).toBe(TEXT);
  });

  it("HTML だけなら文字にする。本文がなければ null", () => {
    expect(extractMailText({ mimeType: "text/html", body: { data: b64("<p>注文番号：1</p><p>合計 100円</p>") } })).toBe("注文番号：1\n合計 100円");
    expect(extractMailText({ mimeType: "multipart/mixed", parts: [{ mimeType: "image/png", filename: "a.png", body: { attachmentId: "y" } }] })).toBeNull();
  });
});
