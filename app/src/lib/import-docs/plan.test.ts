// 書類の突き合わせと、便ごとの原価（作り物の書類）
import { describe, expect, it } from "vitest";
import { parseDoc, type ParsedDoc } from "@/lib/import-docs/parse";
import { buildPlan, purchaseLines, toYenFifo } from "@/lib/import-docs/plan";
import { readWorkbook } from "@/lib/import-docs/sheet";
import { importFiles, TXNS } from "@/test/import-docs-fixtures";

const docs = async (txns = TXNS, skip: string[] = []): Promise<ParsedDoc[]> =>
  Promise.all((await importFiles(txns)).filter((f) => !skip.includes(f.name)).map(async (f) => parseDoc(await readWorkbook(f.bytes))));

describe("元 → 円", () => {
  it("古い入金から使い、足りない分は最後のレート。合計は両替した円とぴったり合う", () => {
    expect(toYenFifo([{ fen: 10000, rate: 200000 }, { fen: 10000, rate: 250000 }], [5000, 10000, 5000])).toEqual({ yen: [1000, 2250, 1250], overdrawnFen: 0 });
    expect(toYenFifo([{ fen: 100, rate: 200000 }], [200])).toEqual({ yen: [40], overdrawnFen: 100 });
    // 0.33元 × 20.5円 を3回：1件ずつ丸めると 21 になるが、合計 20.295 円に合わせて 20
    expect(toYenFifo([{ fen: 99, rate: 205000 }], [33, 33, 33]).yen.reduce((a, b) => a + b)).toBe(20);
  });
});

describe("突き合わせと原価", () => {
  it("5つの書類から、便ごとの商品代と諸費用を出す", async () => {
    const p = buildPlan(await docs());
    expect(p.errors).toEqual([]);
    const [sea, ocs] = p.shipments;
    expect(sea.goods.map((g) => [g.itemId, g.qty, g.yen])).toEqual([["9-1", 10, 8200], ["9-2", 4, 738], ["9-4", 10, 410]]);
    expect(sea.costs.map((c) => [c.kind, c.yen])).toEqual([["cn_shipping", 533], ["intl_shipping", 205], ["intl_shipping", 2050]]);
    expect(ocs.goods.map((g) => [g.itemId, g.qty, g.yen])).toEqual([["9-4", 20, 820], ["9-5", 10, 1435], ["9-6", 10, 1845]]);
    expect(ocs.costs.map((c) => [c.kind, c.yen])).toEqual([["intl_shipping", 615]]);
    expect([sea.shippedOn, ocs.shippedOn]).toEqual(["2026-01-13", "2026-01-11"]);
    // 便の合計 ＋ 未発送 ＝ 払った 877元 × 20.5円
    expect([purchaseLines(sea).total, purchaseLines(ocs).total, p.pending.map((x) => [x.itemId, x.qty, x.yen])]).toEqual([12136, 4715, [["9-7", 5, 1128]]]);
    expect(12136 + 4715 + 1128).toBe(Math.round(877 * 20.5));
    expect(p.deposits).toEqual([{ txnNo: "Y9-D260105001", on: "2026-01-05", fen: 80000, rate: 205000, yen: 16400 }]);
    expect(p.warnings.some((w) => w.includes("77元 足りていません"))).toBe(true);
  });
  it("品名が合わない行は合計で見つけて「要確認」、パレット費用は船便とみて「要確認」にする", async () => {
    const p = buildPlan(await docs());
    expect(p.shipments[0].rows.map((r) => r.how)).toEqual(["packing", "packing", "packing"]);
    expect(p.shipments[1].rows.map((r) => [r.key, r.how, r.needsCheck])).toEqual([
      ["Y9-260101003#9-4", "price", false],
      ["Y9-260101004#9-5", "group", true],
      ["Y9-260101004#9-6", "group", true],
    ]);
    expect(p.expenses.map((e) => [e.note, e.shipNo, e.needsCheck])).toContainEqual(["ペレット費用10元", "6000000001", true]);
  });
  it("人が選んだものを優先する", async () => {
    const p = buildPlan(await docs(), { rows: { "26000000002:1": "Y9-260101004#9-6", "26000000002:2": "Y9-260101004#9-5" }, expenses: { "Y9-D260114001": "" } });
    expect(p.shipments[1].goods.map((g) => [g.itemId, g.yen])).toEqual([["9-4", 820], ["9-5", 1845], ["9-6", 1435]]);
    expect(p.shipments[0].costs.map((c) => c.yen)).toEqual([533, 2050]);
    expect(p.warnings.some((w) => w.includes("ペレット費用10元") && w.includes("どの便にも入れていません"))).toBe(true);
    // 注文より多く選んだら止める
    expect(buildPlan(await docs(), { rows: { "26000000002:1": "Y9-260101005#9-7" } }).errors.join()).toContain("5個ですが、便に10個");
  });
  it("発送されなかった商品の返金は、届いた商品の原価を下げない。額が合わない返金は、全部の商品で分けて知らせる", async () => {
    expect(buildPlan(await docs()).warnings.some((w) => w.includes("54元") && w.includes("「颜色:Y白」1個"))).toBe(true);
    const txns = TXNS.map((t) => (t[1] === "Y9-D260120001" ? ([...t.slice(0, 4), "商品代金:10.00元,中国国内送料:0.00元,", 1000] as typeof t) : t));
    const p = buildPlan(await docs(txns));
    expect(p.warnings.some((w) => w.includes("発送されていない商品の額と合いません"))).toBe(true);
    // 商品代 80元 × 20.5円 を 40:60 で分ける
    expect(p.shipments[0].goods.find((g) => g.itemId === "9-2")!.yen).toBe(656);
    expect(p.pending.map((x) => x.itemId)).toEqual(["9-3", "9-7"]);
  });
  it("箱の容積：1箱に1種類ならそのまま、混ざった箱は申告の金額の比", async () => {
    expect(buildPlan(await docs()).boxes).toEqual({
      "9-1": { volumeMl: 60000, weightG: 6000, shared: false },
      "9-2": { volumeMl: 3000, weightG: 500, shared: true },
      "9-4": { volumeMl: 600, weightG: 100, shared: true },
    });
  });
  it("足りない書類・抜けた期間・決められない行は、黙って計算しない", async () => {
    expect(buildPlan(await docs(TXNS, ["ledger.xlsx"])).errors).toEqual(["入出金明細がありません。"]);
    expect(buildPlan(await docs(TXNS.slice(1))).errors.join()).toContain("両替した入金");
    expect(buildPlan(await docs(TXNS.filter((t) => t[2] !== "Y9-260101001"))).errors.join()).toContain("Y9-260101001 の支払いが、入出金明細にありません");
    const gap = await docs();
    for (const d of gap) if (d.kind === "ledger") d.entries.splice(3, 1);
    expect(buildPlan(gap).errors.join()).toContain("残高が");
    expect(buildPlan(await docs(TXNS, ["packing.xlsx", "ocs.xls"])).errors.join()).toContain("どの注文の商品か決められません");
    expect(buildPlan(await docs(TXNS, ["tw.xlsx"])).errors.join()).toContain("出荷リストと");
  });
  it("同じ書類を2回入れても、結果は同じ", async () => {
    const d = await docs();
    const twice = [...d, ...d.filter((x) => x.kind !== "packing")];
    expect(buildPlan(twice)).toEqual(buildPlan(d));
  });
});
