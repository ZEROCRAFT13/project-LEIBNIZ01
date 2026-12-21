// 出品台帳の見込み原価と売価（テスト用 DB。データはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";
import { ackChildPrice, fillSuggestedPrices, getPricingSettings, getSeriesPricing, restorePrices, savePricingSettings, setChildPrice, setPartEstCost, setPricesByMargin } from "@/lib/listing/pricing";
import { suggestPrice } from "@/lib/listing/pricing-calc";

let owner = 0;
let seriesId = 0;
const parse = (b: unknown) => {
  const r = parseLedgerBackup(JSON.stringify(b));
  if (!r.ok) throw new Error(r.message);
  return r.data;
};
const child = async (key: string) => {
  const p = (await getSeriesPricing(seriesId))!;
  const [{ id }] = await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_children WHERE key = $1`, [key]);
  return p.children.find((c) => c.id === id)!;
};

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await importLedger(owner, "p.json", parse(ledgerBackup({ prefix: "p", extraChild: true, seriesName: "ダミーP" })));
  seriesId = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_series WHERE key = 'ps1'`))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("見込み原価と売価", () => {
  it("内訳：項目の部品 × 数、固定の部品（ファン2枠）、ルールの加算。単価のない部品は知らせる", async () => {
    const k1 = await child("pk1");
    // ケース 6,800 + RTX 5060 46,000 + CPU 21,000 + メモリ 6,500×2 + SSD 9,800 + B550 11,000 + ファン 900×3 + ファン2 900（OS は単価なし）
    expect(k1.base).toBe(111200);
    expect(k1.missing).toEqual(["Windows 11 Home"]);
    expect(k1.suggested).toBeNull();
    expect(k1.issues.map((i) => i.code)).toEqual(["cost"]);
    expect(k1.lines.map((l) => l.label)).toEqual(["ケース", "グラボ", "CPU", "メモリ", "SSD", "マザーボード", "OS", "ケースファン1", "ケースファン2"]);
  });

  it("単価を入れると、利益と提案の売価が出る。RTX 5070 にはルールの加算が付く", async () => {
    const os = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE key = 'pos'`))[0].id;
    expect(await setPartEstCost(owner, os, 14500)).toMatchObject({ ok: true });
    expect(await setPartEstCost(owner, os, -1)).toMatchObject({ ok: false });
    const st = await getPricingSettings();
    const k1 = await child("pk1");
    expect(k1.base).toBe(125700);
    expect(k1.suggested).toBe(suggestPrice(st, 125700));
    expect(k1.issues).toEqual([]);
    expect(k1.ev.profit).toBeGreaterThan(0);
    const k2 = await child("pk2");
    expect(k2.base).toBe(125700 - 46000 + 88000 + 2500);
  });

  it("売価を空にして提案を入れる。赤字は確認するまで止める", async () => {
    const k1 = await child("pk1");
    expect(await setChildPrice(owner, k1.id, null)).toMatchObject({ ok: true });
    expect((await child("pk1")).issues.map((i) => i.code)).toEqual(["noprice"]);
    expect(await setChildPrice(owner, k1.id, 12.5)).toMatchObject({ ok: false });
    const r = await fillSuggestedPrices(owner, seriesId);
    expect(r).toMatchObject({ ok: true, message: "1 件に提案の売価を入れました。" });
    expect((await child("pk1")).price).toBe(k1.suggested);
    const k2 = await child("pk2");
    await setChildPrice(owner, k2.id, 150000);
    expect((await child("pk2")).issues.map((i) => i.code)).toContain("loss");
    expect(await ackChildPrice(owner, k2.id, "loss")).toMatchObject({ ok: true });
    expect((await child("pk2")).issues.map((i) => i.code)).not.toContain("loss");
    // 売価を変えたら、もう一度確認が要る
    await setChildPrice(owner, k2.id, 149800);
    expect((await child("pk2")).issues.map((i) => i.code)).toContain("loss");
  });

  it("上位の構成なのに安い。設定を変えると提案も変わる", async () => {
    const k2 = await child("pk2");
    await setChildPrice(owner, k2.id, 190000);
    const k4 = await child("pk4");
    await setChildPrice(owner, k4.id, 205800);
    expect((await child("pk2")).issues.map((i) => i.code)).toContain("invert");
    const st = await getPricingSettings();
    await savePricingSettings(owner, { ...st, targetMargin: 20 });
    const k1 = await child("pk1");
    expect(k1.suggested).toBe(suggestPrice({ ...st, targetMargin: 20 }, 125700));
    await savePricingSettings(owner, st);
  });

  it("利益率を選んで売価を入れる（5%刻み。1つ・まとめて）。まとめては元に戻せる", async () => {
    const st = await getPricingSettings();
    const k1 = await child("pk1");
    expect(k1.options.map((o) => o.pct)).toEqual([5, 10, 15, 20, 25, 30]);
    expect(k1.options.find((o) => o.pct === 15)!.price).toBe(suggestPrice(st, k1.base, 15));
    expect(await setPricesByMargin(owner, seriesId, 12, null)).toMatchObject({ ok: false });
    // 1つだけ
    const one = await setPricesByMargin(owner, seriesId, 15, [k1.id]);
    expect(one).toMatchObject({ ok: true, message: "1 件の売価を、利益率 15% になる額に変えました。" });
    expect((await child("pk1")).price).toBe(suggestPrice(st, k1.base, 15));
    expect(await setPricesByMargin(owner, seriesId, 15, [k1.id])).toMatchObject({ ok: false, message: "すべて、すでに利益率 15% の売価です。" });
    // まとめて → 元に戻す
    const before = await getSeriesPricing(seriesId);
    const all = await setPricesByMargin(owner, seriesId, 25, null);
    expect(all.ok).toBe(true);
    const after = await getSeriesPricing(seriesId);
    for (const c of after!.children.filter((c) => c.enabled && !c.excluded && c.missing.length === 0)) expect(c.price).toBe(suggestPrice(st, c.base, 25));
    expect(await restorePrices(owner, seriesId, all.before)).toMatchObject({ ok: true });
    const back = await getSeriesPricing(seriesId);
    expect(back!.children.map((c) => [c.id, c.price])).toEqual(before!.children.map((c) => [c.id, c.price]));
    // ほかのシリーズの構成は戻さない・形の違う内容は読まない
    expect(await restorePrices(owner, seriesId + 99999, all.before)).toMatchObject({ ok: true, message: "0 件の売価を元に戻しました。" });
    expect(await restorePrices(owner, seriesId, [{ id: "x", price: 1 }])).toMatchObject({ ok: false });
  });
});
