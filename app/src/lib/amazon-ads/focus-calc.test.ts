import { describe, expect, it } from "vitest";
import { ownKeywords, parseRivalForm, rivalKeywords, rivalsFor, sameBrand, type Rival } from "./focus-calc";

const base = { scope: "all", stance: "target", label: "" };
const rv = (id: number, scope: string, stance: "target" | "avoid", kind: "asin" | "brand", value: string): Rival => ({ id, scope, stance, kind, value, label: "" });

describe("想定敵の登録", () => {
  it("ASIN・商品ページの URL・ブランド名を読み分ける", () => {
    expect(parseRivalForm({ ...base, value: " b0zzrival1 " })).toMatchObject({ ok: true, value: { kind: "asin", value: "B0ZZRIVAL1" } });
    expect(parseRivalForm({ ...base, value: "https://www.amazon.co.jp/abc/dp/B0ZZRIVAL1/ref=x?th=1" })).toMatchObject({ ok: true, value: { kind: "asin", value: "B0ZZRIVAL1" } });
    expect(parseRivalForm({ ...base, value: "テスト　競合社" })).toMatchObject({ ok: true, value: { kind: "brand", value: "テスト 競合社" } });
    expect(parseRivalForm({ ...base, value: "https://www.amazon.co.jp/s?k=x" }).ok).toBe(false);
    expect(parseRivalForm({ ...base, value: "あ" }).ok).toBe(false);
    expect(parseRivalForm({ ...base, stance: "x", value: "B0ZZRIVAL1" }).ok).toBe(false);
    expect(parseRivalForm({ ...base, scope: "series:x", value: "B0ZZRIVAL1" }).ok).toBe(false);
  });

  it("シリーズの登録が全体より優先。シリーズどうしで食いちがえば当てない", () => {
    const rs = [rv(1, "all", "target", "asin", "B0ZZRIVAL1"), rv(2, "series:1", "avoid", "asin", "B0ZZRIVAL1"), rv(3, "series:2", "target", "brand", "競合A"), rv(4, "all", "avoid", "brand", "競合B")];
    expect(rivalsFor(rs, ["series:1"]).asins).toEqual([]);
    expect(rivalsFor(rs, ["series:2"])).toMatchObject({ asins: [{ asin: "B0ZZRIVAL1" }], brands: ["競合A"], avoidBrands: ["競合B"] });
    const both = rivalsFor(rs, ["series:1", "series:2"]);
    expect(both.asins).toEqual([]);
    expect([...both.avoidAsins]).toEqual(["B0ZZRIVAL1"]);
    expect(rivalsFor(rs, ["sku:9"]).asins).toHaveLength(1);
  });

  it("ブランドは書き方をそろえて比べる", () => {
    expect(sameBrand("ＴＥＳＴ Gaming", ["testgaming"])).toBe(true);
    expect(sameBrand("", ["x"])).toBe(false);
  });
});

it("キーワード：自社はブランド名とシリーズ名、想定敵はブランド名から。重なりは1つに", () => {
  expect(ownKeywords("LUXARC", ["MEISTER"]).map((k) => [k.keyword, k.matchType])).toEqual([["LUXARC", "PHRASE"], ["MEISTER ゲーミングPC", "PHRASE"], ["LUXARC MEISTER", "EXACT"]]);
  expect(rivalKeywords(["競合A", "競合a"]).map((k) => [k.keyword, k.matchType])).toEqual([["競合A", "EXACT"], ["競合A ゲーミングPC", "PHRASE"], ["競合A デスクトップ", "PHRASE"]]);
});
