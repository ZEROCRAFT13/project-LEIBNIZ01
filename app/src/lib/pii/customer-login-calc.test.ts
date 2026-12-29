import { describe, expect, it } from "vitest";
import { codeMail, parseCode, parseCustomerEmail } from "./customer-login-calc";

describe("お客様の本人確認の文面と形", () => {
  it("アドレスは1つだけ。改行・複数・形のちがうものは止める", () => {
    expect(parseCustomerEmail(" Dummy.Taro+pc@Example.com ")).toBe("dummy.taro+pc@example.com");
    for (const bad of ["", "a@b", "a@example.com,b@example.com", "a@example.com\nBcc: b@example.com", "名前 <a@example.com>", "a@-x.com", null, 1]) {
      expect(parseCustomerEmail(bad), String(bad)).toBeNull();
    }
  });
  it("コードは6桁。全角と空白は読む", () => {
    expect(parseCode("０１２ 345")).toBe("012345");
    for (const bad of ["12345", "1234567", "12a456", null]) expect(parseCode(bad)).toBeNull();
  });
  it("メールは定型文。リンクも宣伝も入れない", () => {
    const m = codeMail("ZERO-BIT", "012345");
    expect(m.subject).toBe("【ZERO-BIT】確認コード");
    expect(m.body).toContain("確認コード：012345");
    expect(m.subject + m.body).not.toMatch(/https?:|レビュー|割引/);
  });
});
