// FBA の出荷レポートの読み方と、頼む月の決め方（注文番号・SKU は作ったダミー）
import { describe, expect, it } from "vitest";
import { nextShipmentMonth, parseShipmentReport, shipmentReportRange, type ShipmentRequest } from "@/lib/amazon/shipment-report-calc";

const HEAD = "shipment-date\tsku\tfnsku\tasin\tfulfillment-center-id\tquantity\tamazon-order-id\tcurrency\titem-price-per-unit\tshipping-amount\tgift-wrap-amount\tship-city\tship-state\tship-postal-code";
const row = (date: string, order: string, qty = "1", sku = "ZB-T-FBA") => `${date}\t${sku}\tX000TEST01\tB0TESTC001\tTST1\t${qty}\t${order}\tJPY\t159800\t0\t0\tダミー市\tダミー県\t000-0000`;
const A = "503-0000000-0000901";

describe("出荷レポートを読む", () => {
  it("注文番号・SKU・発送した時刻・数だけを取り出す（配送先と金額は入れない）", () => {
    expect(parseShipmentReport([HEAD, row("2026-12-20T23:30:00+09:00", A)].join("\r\n"))).toEqual({
      rows: [{ orderNo: A, sellerSku: "ZB-T-FBA", shippedAt: new Date("2026-12-20T14:30:00Z"), qty: 1 }],
      skipped: 0,
    });
  });
  it("同じ時刻の行は足し、別の時刻の発送は分ける", () => {
    const r = parseShipmentReport([HEAD, row("2026-12-20T10:00:00+00:00", A), row("2026-12-20T10:00:00+00:00", A, "2"), row("2026-12-21T10:00:00+00:00", A)].join("\n"));
    expect(r?.rows.map((x) => x.qty)).toEqual([3, 1]);
  });
  it("時差のない時刻・0台・壊れた番号の行は飛ばして数える", () => {
    const r = parseShipmentReport([HEAD, row("2026-12-20T10:00:00", A), row("2026-12-20T10:00:00Z", A, "0"), row("2026-12-20T10:00:00Z", A, ""), row("2026-12-20T10:00:00Z", "S01-1")].join("\n"));
    expect(r).toEqual({ rows: [], skipped: 4 });
  });
  it("見出しだけなら0件。要る欄がなければ null", () => {
    expect(parseShipmentReport(HEAD)).toEqual({ rows: [], skipped: 0 });
    expect(parseShipmentReport("sku\tquantity\nA\t1")).toBeNull();
    expect(parseShipmentReport("")).toBeNull();
  });
});

describe("頼む月", () => {
  const now = new Date("2026-12-28T03:00:00Z");
  const req = (month: string, requestedAt: string, status: ShipmentRequest["status"] = "done"): ShipmentRequest => ({ month, status, requestedAt: new Date(requestedAt) });
  const next = (rs: ShipmentRequest[], at = now, today = "2026-12-28") => nextShipmentMonth(today, at, rs);

  it("今月を先に、そのあと前の月へさかのぼる", () => {
    expect(next([])).toBe("2026-12-01");
    expect(next([req("2026-12-01", "2026-12-28T02:00:00Z")])).toBe("2026-11-01");
    expect(next([req("2026-12-01", "2026-12-28T02:00:00Z"), req("2026-11-01", "2026-12-28T01:00:00Z")])).toBe("2026-10-01");
  });
  it("今月は6時間たったら取り直す", () => {
    expect(next([req("2026-12-01", "2026-12-27T21:00:00Z")])).toBe("2026-12-01");
  });
  it("終わった月は、月が変わって2日たってから取ったもので締める", () => {
    const jan = new Date("2027-01-05T03:00:00Z");
    const current = req("2027-01-01", "2027-01-05T02:00:00Z");
    expect(next([current, req("2026-12-01", "2027-01-01T03:00:00Z")], jan, "2027-01-05")).toBe("2026-12-01");
    expect(next([current, req("2026-12-01", "2027-01-02T15:00:00Z")], jan, "2027-01-05")).toBe("2026-11-01");
  });
  it("失敗した月は1日おく。13か月前まで取れたら終わり", () => {
    expect(next([req("2026-12-01", "2026-12-27T12:00:00Z", "failed")])).toBe("2026-11-01");
    const all = Array.from({ length: 14 }, (_, i) => req(new Date(Date.UTC(2026, 11 - i, 1)).toISOString().slice(0, 10), "2026-12-28T02:00:00Z"));
    expect(all.at(-1)?.month).toBe("2025-11-01");
    expect(next(all)).toBeNull();
    expect(next(all.slice(0, -1))).toBe("2025-11-01");
  });
  it("期間は日本時間の月のはじめから終わりまで。今月は今まで", () => {
    expect(shipmentReportRange("2026-11-01", now)).toEqual({ dataStartTime: "2026-11-01T00:00:00+09:00", dataEndTime: "2026-11-30T14:59:59.000Z" });
    expect(shipmentReportRange("2026-12-01", now).dataEndTime).toBe("2026-12-28T03:00:00.000Z");
  });
});
