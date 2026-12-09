// 書類の読み取りの決め方（DB を使わない。値は作り物）
import { describe, expect, it } from "vitest";
import { clipText, parseDocumentReading } from "@/lib/ai/read-document-calc";

describe("書類の読み取り", () => {
  it("読んだ値を確かめ、合わない項目は入れない", () => {
    expect(
      parseDocumentReading(
        { kind: "invoice", issued_on: "2026/12/05", counterparty: " 見本商事　株式会社 ", total_amount: 12980, invoice_reg_no: "T1234-5678-90123" },
        "2026-12-10",
      ),
    ).toEqual({ kind: "invoice", issuedOn: "2026-12-05", counterparty: "見本商事 株式会社", amount: 12980, invoiceRegNo: "T1234567890123" });
    expect(
      parseDocumentReading({ kind: "bill", issued_on: "2026-02-30", counterparty: "", total_amount: -5, invoice_reg_no: "T123" }, "2026-12-10"),
    ).toEqual({ kind: null, issuedOn: null, counterparty: null, amount: null, invoiceRegNo: null });
    // 先の日付・小数の金額・古すぎる日付は入れない
    expect(parseDocumentReading({ issued_on: "2027-01-01", total_amount: 100.5 }, "2026-12-10")).toMatchObject({ issuedOn: null, amount: null });
    expect(parseDocumentReading({ issued_on: "2026年12月11日" }, "2026-12-10")?.issuedOn).toBe("2026-12-11");
    expect(parseDocumentReading("ちがう形", "2026-12-10")).toBeNull();
  });

  it("長い文字は、前と後ろ（合計・登録番号）を残して切る", () => {
    const text = "あ".repeat(5000) + "合計 12,980円 T1234567890123";
    const c = clipText(text, 1000);
    expect(c.length).toBeLessThanOrEqual(1020);
    expect(c).toContain("T1234567890123");
    expect(c.startsWith("あ")).toBe(true);
    expect(clipText("短い  文字")).toBe("短い 文字");
  });
});
