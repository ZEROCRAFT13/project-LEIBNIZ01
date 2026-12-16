// 商品画像の中身の決め方（DB なし。データはすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { genDefaults, genPlan, genView, hash, imagesFor, tplLine, type GenInput } from "./imagegen-calc";
import { makeResolver, type TplPart } from "./tpl-calc";

const P = (name: string, code: string): TplPart => ({ name, title: name, amazon: name, code, desc: "", cost: null, attrs: {} });
const resolve = makeResolver({
  series: { name: "ダミー", code: "DM", warranty: "2年", vars: [], skuTpl: "" },
  brand: "",
  axes: [
    { name: "CPU", categoryName: "CPU", part: P("Ryzen 7 5700X", "R75700X"), qty: 1, sum: false },
    { name: "グラボ", categoryName: "グラボ", part: P("RTX 5070", "5070"), qty: 1, sum: false },
    { name: "メモリ", categoryName: "メモリ", part: P("DDR4 16GB", "16"), qty: 2, sum: true },
  ],
  slots: [],
  extra: { sku: "DM-5070", title: "t" },
});
const known = (k: string) => ["sku", "title", "CPU", "グラボ", "メモリ", "SSD"].includes(k.split(".")[0]);
const entries = [
  { key: "CPU", categoryName: "CPU", partCategory: "cpu" },
  { key: "グラボ", categoryName: "グラボ", partCategory: "gpu" },
  { key: "メモリ", categoryName: "メモリ", partCategory: "memory" },
];
const base = (over: Partial<GenInput> = {}): GenInput => ({
  gen: genDefaults(entries, "2年"),
  imageShared: { gen: { games: [{ game: "Apex", cond: "WQHD" }] } },
  seriesName: "ダミー",
  sku: "DM-5070",
  resolve,
  known,
  parts: [
    { key: "pc", name: "ブラック", code: "BK", partCategory: "case", image: { photo: "m-aaaa.png" } },
    { key: "pcpu", name: "Ryzen 7 5700X", code: "R75700X", partCategory: "cpu", image: {} },
    { key: "pgpu", name: "RTX 5070", code: "5070", partCategory: "gpu", image: { fps: [240] } },
  ],
  hasPhoto: (r) => r === "m-aaaa.png",
  ...over,
});

describe("画像の中身", () => {
  it("台帳と同じ要約・1行の型", () => {
    expect(hash("abc")).toBe("3772q3"); // 台帳の関数で出した値
    expect(hash("")).toBe("45h");
    expect(tplLine("{CPU}[ / {SSD}]", resolve, known)).toEqual({ text: "Ryzen 7 5700X", empty: [], unknown: [] });
    expect(tplLine("{XYZ}", resolve, known).unknown).toEqual(["XYZ"]);
  });
  it("5種類。写真のない CPU は作れない。名前は種類_対象_要約.jpg", () => {
    const v = genView(base())!;
    const by = Object.fromEntries(v.items.map((i) => [i.kind, i]));
    expect(by.main).toMatchObject({ slot: "MAIN", ok: true, stem: "main_BK" });
    expect(by.main.name).toMatch(/^main_BK_[0-9a-z]{4}\.jpg$/);
    expect(by.hero).toMatchObject({ ok: true, stem: "hero_DM-5070" });
    expect(by.hero.data.rows).toEqual([["CPU", "Ryzen 7 5700X"], ["メモリ", "DDR4 16GB×2"], ["GPU", "RTX 5070"]]);
    expect(by.cpu).toMatchObject({ ok: false, need: ["CPU の写真"] });
    expect(by.gpu).toMatchObject({ ok: true, data: { brand: "NVIDIA GeForce", name: "RTX 5070", photo: "builtin:gpu" } });
    expect(by.spec.ok).toBe(true);
    expect(Object.keys(v.files).sort()).toEqual(["MAIN", "PT01", "PT03", "PT04"]);
  });
  it("台帳の写真（ここにない名前）は選び直す。中身が変われば名前も変わる", () => {
    const v = genView(base({ parts: [{ key: "pc", name: "ブラック", code: "BK", partCategory: "case", image: { photo: "ledgerid123" } }] }))!;
    expect(v.items.find((i) => i.kind === "main")!.need[0]).toMatch(/台帳の写真は移せない/);
    const a = genView(base())!.items.find((i) => i.kind === "hero")!.name;
    const b = genView(base({ gen: { ...genDefaults(entries, "2年"), heroLines: "ちがう見出し" } }))!.items.find((i) => i.kind === "hero")!.name;
    expect(a).not.toBe(b);
    expect(genView(base({ gen: {} }))).toBeNull();
  });
  it("シリーズ全体で同じ画像は1枚。足りない入力をまとめる", () => {
    const plan = genPlan([
      { sku: "A", gen: genView(base({ sku: "A" })) },
      { sku: "B", gen: genView(base({ sku: "B" })) },
    ]);
    const main = plan.items.filter((i) => i.kind === "main");
    expect(main).toHaveLength(1);
    expect(main[0].skus).toEqual(["A", "B"]);
    expect(plan.lacks).toEqual([{ kind: "cpu", need: "CPU の写真", whos: ["Ryzen 7 5700X"], count: 2 }]);
  });
  it("画像の割り当て：パーツで決まる位置・組ごと・共通。作る画像がいちばん強い", () => {
    const images = { by: ["aC"], sets: { bk: { MAIN: "bk_main.jpg", PT05: "bk_side.jpg" } }, common: { PT06: "common.jpg" }, per: { PT07: { axis: "aG", map: { g70: "g70.jpg" } } } };
    const gen = genView(base())!;
    const f = imagesFor(images, ["aC", "aG"], { aC: "bk", aG: "g70" }, gen);
    expect(f.PT05).toBe("bk_side.jpg");
    expect(f.PT06).toBe("common.jpg");
    expect(f.PT07).toBe("g70.jpg");
    expect(f.MAIN).toMatch(/^main_BK_/);
    expect(f.PT02).toBeUndefined(); // CPU は入力が足りないので、手の割り当ても使わない
  });
  it("初期値：スペック表の行と保証", () => {
    const g = genDefaults(entries, "2年") as { specRows: { k: string; v: string }[] };
    expect(g.specRows.map((r) => r.k)).toEqual(["CPU", "GPU", "メモリ", "保証", "サポート体制"]);
    expect(g.specRows[3].v).toBe("出荷日より{保証}間");
  });
});
