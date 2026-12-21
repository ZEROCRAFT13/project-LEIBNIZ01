// セールの決まり（追加設計書 7章）。名前・数字は作ったダミー
import { describe, expect, it } from "vitest";
import { parseSaleForm, saleDates, withSalePct } from "@/lib/amazon-ads/sale-calc";

const now = new Date("2026-12-21T03:00:00Z");
const ok = { name: "テスト 年末セール", campaignIds: ["81001", "81001", "x"], starts: "2026-12-26T00:00", ends: "2027-01-01T00:00", bidPct: "130", budgetAdd: "500" };

describe("セールの登録", () => {
  it("名前・対象（重なりと形のおかしい ID は外す）・日時（日本時間）・倍率・上乗せ（100円単位）を読む", () => {
    const r = parseSaleForm(ok, now);
    expect(r).toEqual({ ok: true, sale: { name: "テスト 年末セール", campaignIds: ["81001"], startsAt: new Date("2026-12-25T15:00:00Z"), endsAt: new Date("2026-12-31T15:00:00Z"), bidPct: 130, budgetAdd: 500 } });
  });
  it("おかしな入力は理由を返す", () => {
    expect(parseSaleForm({ ...ok, bidPct: "250" }, now).ok).toBe(false);
    expect(parseSaleForm({ ...ok, budgetAdd: "550" }, now).ok).toBe(false);
    expect(parseSaleForm({ ...ok, ends: "2026-12-25T00:00" }, now).ok).toBe(false);
    expect(parseSaleForm({ ...ok, ends: "2027-02-01T00:00" }, now).ok).toBe(false); // 31日を超える
    expect(parseSaleForm({ ...ok, campaignIds: [] }, now).ok).toBe(false);
    expect(parseSaleForm({ ...ok, starts: "2026-12-01T00:00", ends: "2026-12-02T00:00" }, now).ok).toBe(false); // もう終わった
  });
});

describe("入札とセールの日", () => {
  it("入札 ＝ 時間帯の割合 × セールの倍率", () => {
    expect(withSalePct(120, 130)).toBe(156);
    expect(withSalePct(80, null)).toBe(80);
  });
  it("セールの日（日本時間の日付）", () => {
    expect(saleDates(new Date("2026-12-25T15:00:00Z"), new Date("2026-12-27T15:00:00Z"))).toEqual(["2026-12-26", "2026-12-27"]);
    expect(saleDates(new Date("2026-12-26T03:00:00Z"), new Date("2026-12-26T09:00:00Z"))).toEqual(["2026-12-26"]);
  });
});
