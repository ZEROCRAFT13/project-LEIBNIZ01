// 出品台帳のタイトル・SKU・説明文（テスト用 DB。データはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";
import { alignSkus, getSeriesTexts, saveSeriesTemplates, setChildFeat } from "@/lib/listing/texts";

let owner = 0;
let seriesId = 0;
const parse = (b: unknown) => {
  const r = parseLedgerBackup(JSON.stringify(b));
  if (!r.ok) throw new Error(r.message);
  return r.data;
};
const keyed = async () => {
  const t = (await getSeriesTexts(seriesId))!;
  const ids = await query<{ id: number; key: string }>(`SELECT id::int AS id, key FROM core.listing_children WHERE series_id = $1`, [seriesId]);
  const by = new Map(ids.map((r) => [r.key, r.id]));
  return { t, c: (k: string) => t.children.find((x) => x.id === by.get(k))! };
};

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const b = ledgerBackup({ prefix: "x", extraChild: true, seriesName: "ダミーX" });
  b.series[0].code = "DX";
  b.series[0].parentLive = false;
  b.series[0].parentSku = "";
  await importLedger(owner, "x.json", parse(b));
  seriesId = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_series WHERE key = 'xs1'`))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("タイトル・SKU・説明文", () => {
  it("型どおりの SKU（登録済みは固定）、タイトル、親、注意", async () => {
    const { t, c } = await keyed();
    expect(t.parent).toMatchObject({ sku: "DX-PARENT", auto: true, storedSku: "" });
    expect(c("xk1")).toMatchObject({ sku: "DMX-K1", skuAuto: false, title: "ゲーミングPC ダミーX Ryzen 7 5700X RTX 5060" });
    expect(c("xk2")).toMatchObject({ sku: "DX-5070", storedSku: "DMX-K2", skuAuto: true });
    expect(c("xk4").sku).toBe("DX-5060");
    // k1 と k4 は同じ組み合わせ。特長が空
    expect(c("xk1").issues.map((i) => i.code)).toEqual(expect.arrayContaining(["vardup", "feat"]));
    expect(c("xk2").issues.map((i) => i.code)).toEqual(["feat", "bfew"]); // 箇条書きが1つだけ
    expect(c("xk3").issues).toEqual([]); // 出品しない
  });

  it("特長と型を保存すると、説明文とタイトルが変わる", async () => {
    let { c } = await keyed();
    expect(await setChildFeat(owner, c("xk2").id, "{グラボ}で4Kも快適")).toMatchObject({ ok: true });
    expect(await saveSeriesTemplates(owner, seriesId, { titleTpl: "ゲーミングPC {シリーズ} {グラボ} {メモリ}メモリ", parentTitleTpl: "ゲーミングPC {シリーズ}", skuTpl: "{シリーズコード}-{グラボ.code}-{メモリ.code}", bullets: ["【特長】{特長}", "【メモリ】{メモリ}[ / {ケースファン2}]"], highlight: "", body: "" })).toMatchObject({ ok: true });
    ({ c } = await keyed());
    expect(c("xk2").title).toBe("ゲーミングPC ダミーX RTX 5070 DDR4 16GB×2メモリ"); // 数字で始まらない書き方は ×2 を添える（台帳と同じ）
    expect(c("xk2").sku).toBe("DX-5070-32");
    expect(c("xk2").desc.bullets.slice(0, 2)).toEqual(["【特長】RTX 5070で4Kも快適", "【メモリ】DDR4 16GB×2 / 120mm ファン"]);
    expect(c("xk2").issues.map((i) => i.code)).toEqual(["bfew"]); // 箇条書きが2つ
  });

  it("SKU を型どおりにする（登録済みはそのまま）", async () => {
    const r = await alignSkus(owner, seriesId);
    expect(r).toMatchObject({ ok: true });
    const rows = await query<{ key: string; sku: string }>(`SELECT key, sku FROM core.listing_children WHERE series_id = $1 ORDER BY key`, [seriesId]);
    expect(Object.fromEntries(rows.map((x) => [x.key, x.sku]))).toMatchObject({ xk1: "DMX-K1", xk2: "DX-5070-32", xk4: "DX-5060-32" });
    const [s] = await query<{ parent_sku: string }>(`SELECT parent_sku FROM core.listing_series WHERE id = $1`, [seriesId]);
    expect(s.parent_sku).toBe("DX-PARENT");
    expect(await alignSkus(owner, seriesId)).toMatchObject({ ok: false });
  });
});
