// 台帳のバックアップの読み方（DB なし。データはすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { ledgerBackup } from "./ledger-fixture";
import { parseLedgerBackup, partCategoryOf } from "./ledger-import-calc";

describe("台帳のバックアップを読む", () => {
  it("設定・種類・部品・シリーズ・子の構成をそろえる", () => {
    const r = parseLedgerBackup(JSON.stringify(ledgerBackup()));
    if (!r.ok) throw new Error(r.message);
    const d = r.data;
    expect(d.version).toBe(8);
    expect(d.settings).toMatchObject({ taxMode: "ex", costIn: "ex", feeRate: 8, targetMargin: 12, roundUnit: 1000, roundEnding: 800, brand: "DUMMY PC" });
    expect(d.settings.costLines).toEqual([
      { key: "tl1", name: "組立・検品", type: "fixed", value: 3000, notax: false },
      { key: "tl2", name: "広告費", type: "pct", value: 3, notax: false },
    ]);
    expect(d.settings.columnRules).toHaveLength(1);
    expect(d.categories.map((c) => [c.key, c.partCategory])).toEqual([
      ["case", "case"], ["gpu", "gpu"], ["ssd", "ssd"], ["cpu", "cpu"], ["ram", "memory"], ["mb", "motherboard"], ["os", "os"], ["fan", "fan"], ["tcust", "other"],
    ]);
    expect(d.categories.find((c) => c.key === "ram")).toMatchObject({ maxQty: 4, sumQty: true });
    // 端数は四捨五入、単価なしは null
    expect(d.parts.find((p) => p.key === "tg70")?.estCost).toBe(88000);
    expect(d.parts.find((p) => p.key === "tos")?.estCost).toBeNull();
    const s = d.series[0];
    expect(s.axes.map((a) => a.name)).toEqual(["ケース", "グラボ", "CPU", "メモリ", "SSD"]);
    // 見つからない部品（psu）の固定は外す。ケースファンは2枠
    expect(s.fixed).toEqual([
      { slotKey: "mb", partKey: "tmb", qty: 1 },
      { slotKey: "os", partKey: "tos", qty: 1 },
      { slotKey: "fan", partKey: "tfan", qty: 3 },
      { slotKey: "fan~2", partKey: "tfan", qty: 1 },
    ]);
    // なくなった部品だけのルールは外す
    expect(s.rules).toEqual([{ key: "tr1", conds: [{ axis: "taG", parts: ["tg70"] }], type: "cost", slot: null, part: null, qty: null, label: "大型クーラー", amount: 2500 }]);
    const [k1, k2, k3] = s.children;
    expect(k1).toMatchObject({ key: "tk1", sku: "DUMMY-K1", live: true, asin: "B0DUMMY001", skuAuto: false, price: 199800 });
    expect(k1.sel).toContainEqual({ axisKey: "taR", partKey: "tr16", qty: 2 });
    expect(k1.sel).toHaveLength(5);
    expect(k2.price).toBe(249801);
    expect(k3).toMatchObject({ sku: "", price: null, enabled: false });
    expect(d.notes.join("\n")).toMatch(/写真は取り込んでいません/);
    expect(d.notes.join("\n")).toMatch(/見込みの仕入単価が入っていないパーツが 1 件/);
    expect(d.notes.join("\n")).toMatch(/形のちがう SKU.*1 件/);
    expect(d.notes.join("\n")).toMatch(/0円以下の売価が 1 件/);
    expect(d.notes.join("\n")).toMatch(/円の端数が 2 件/);
    expect(d.notes.join("\n")).toMatch(/固定の部品（psu）/);
  });
  it("バックアップでないもの・サンプルのままのもの", () => {
    expect(parseLedgerBackup("{")).toMatchObject({ ok: false });
    expect(parseLedgerBackup(JSON.stringify({ hello: 1 }))).toMatchObject({ ok: false, message: expect.stringContaining("バックアップではありません") });
    expect(parseLedgerBackup(JSON.stringify({ ...ledgerBackup(), sample: true }))).toMatchObject({ ok: false, message: expect.stringContaining("サンプル") });
  });
  it("自分で足した種類は名前で決める", () => {
    expect(partCategoryOf("c1", "CPUクーラー")).toBe("cooler");
    expect(partCategoryOf("c2", "ケースファン")).toBe("fan");
    expect(partCategoryOf("c3", "電源ユニット")).toBe("psu");
    expect(partCategoryOf("c4", "ストレージ2")).toBe("ssd");
    expect(partCategoryOf("c5", "LEDテープ")).toBe("other");
  });
});
