// 自社の情報と、部品の販売の書類（作ったダミー）
import { describe, expect, it } from "vitest";
import { addDaysYmd, parseCompanyProfile, saleCsv, saleDocLines, saleDocNo } from "@/lib/company-calc";

describe("自社の情報", () => {
  it("形をそろえる（郵便番号のハイフン・全角・登録番号）。空の項目は載せない", () => {
    const r = parseCompanyProfile({
      name: " テスト商会 ",
      representative: "代表　テスト 太郎",
      postalCode: "１０００００１",
      address: "テスト県テスト市1-2-3",
      phone: "03ー0000ー0000",
      email: "Info@Example.jp",
      invoiceRegNo: "t1234567890123",
      bankAccount: "テスト銀行 本店 普通 0000000 テストシヨウカイ",
      paymentTermsDays: "45",
    });
    expect(r).toEqual({
      ok: true,
      value: {
        name: "テスト商会",
        representative: "代表 テスト 太郎",
        postalCode: "100-0001",
        address: "テスト県テスト市1-2-3",
        phone: "03-0000-0000",
        email: "info@example.jp",
        invoiceRegNo: "T1234567890123",
        bankAccount: "テスト銀行 本店 普通 0000000 テストシヨウカイ",
        paymentTermsDays: 45,
      },
    });
    expect(parseCompanyProfile({ name: "テスト商会" })).toMatchObject({ ok: true, value: { postalCode: null, invoiceRegNo: null, paymentTermsDays: 30 } });
  });

  it("形がちがえば断る", () => {
    expect(parseCompanyProfile({ name: "" })).toMatchObject({ ok: false });
    expect(parseCompanyProfile({ name: "x", postalCode: "12-345" })).toMatchObject({ ok: false });
    expect(parseCompanyProfile({ name: "x", invoiceRegNo: "T123" })).toMatchObject({ ok: false });
    expect(parseCompanyProfile({ name: "x", paymentTermsDays: "200" })).toMatchObject({ ok: false });
    expect(parseCompanyProfile({ name: "x", email: "abc" })).toMatchObject({ ok: false });
  });
});

describe("部品の販売の書類", () => {
  it("同じ型番・同じ値段の部品を1行にまとめ、シリアルを並べる。値段がちがえば別の行", () => {
    const lines = saleDocLines([
      { name: "テスト SSD 1TB", modelNo: "TS-1000", serialNo: "S1", price: 9000 },
      { name: "テスト SSD 1TB", modelNo: "TS-1000", serialNo: "S2", price: 9000 },
      { name: "テスト SSD 1TB", modelNo: "TS-1000", serialNo: "S3", price: 9200 },
      { name: "テスト ファン", modelNo: "TF-120", serialNo: null, price: 800 },
    ]);
    expect(lines).toEqual([
      { name: "テスト SSD 1TB", modelNo: "TS-1000", qty: 2, unitPrice: 9000, amount: 18000, serials: ["S1", "S2"] },
      { name: "テスト SSD 1TB", modelNo: "TS-1000", qty: 1, unitPrice: 9200, amount: 9200, serials: ["S3"] },
      { name: "テスト ファン", modelNo: "TF-120", qty: 1, unitPrice: 800, amount: 800, serials: [] },
    ]);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(28000);
  });

  it("書類の番号と支払期限", () => {
    expect(saleDocNo(12)).toBe("PS-000012");
    expect(addDaysYmd("2026-12-10", 30)).toBe("2027-01-09");
    expect(addDaysYmd("2027-02-27", 2)).toBe("2027-03-01");
  });

  it("CSV：部品1個＝1行。BOM 付き。カンマ・ダブルクオートは囲み、式になる値は ' を付ける", () => {
    const csv = saleCsv("PS-000012", "2026-12-10", [
      { name: 'テスト "SSD", 1TB', modelNo: "TS-1000", janCode: "4900000000001", serialNo: "S1", price: 9000 },
      { name: "=テスト", modelNo: "-TF", janCode: null, serialNo: null, price: 800 },
    ]);
    expect(csv.startsWith("﻿書類番号,販売日,品名")).toBe(true);
    const lines = csv.slice(1).trimEnd().split("\r\n");
    expect(lines[1]).toBe('PS-000012,2026-12-10,"テスト ""SSD"", 1TB",TS-1000,4900000000001,S1,9000,10%');
    expect(lines[2]).toBe("PS-000012,2026-12-10,'=テスト,'-TF,,,800,10%");
  });
});
