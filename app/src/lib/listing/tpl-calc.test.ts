// タイトル・SKU・説明文の型（DB なし。データはすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { autoParentSku, derivedProp, descView, makeResolver, partProp, qtyText, renderTpl, skuFromTpl, titleSkuIssues, type TplPart } from "./tpl-calc";

const P = (name: string, title: string, code: string, extra: Partial<TplPart> = {}): TplPart => ({ name, title, amazon: title, code, desc: "", cost: null, attrs: {}, ...extra });
const cpu = P("Ryzen 7 5700X", "Ryzen 7 5700X", "R75700X", { amazon: "AMD Ryzen 7 5700X" });
const gpu = P("RTX 5070", "RTX 5070", "5070");
const ram = P("DDR4 8GB", "8GB", "8");
const fan = P("120mm ファン", "120mmファン", "F12");
const series = { name: "Vistaシリーズ", code: "V5", warranty: "2年", vars: [{ k: "特典", v: "延長保証" }], skuTpl: "ZC-{シリーズコード}{CPU.code}-{グラボ.code}" };
const input = {
  series,
  brand: "DUMMY",
  axes: [
    { name: "CPU", categoryName: "CPU", part: cpu, qty: 1, sum: false },
    { name: "グラボ", categoryName: "グラボ", part: gpu, qty: 1, sum: false },
    { name: "メモリ", categoryName: "メモリ", part: ram, qty: 2, sum: true },
  ],
  slots: [
    { defName: "ケースファン1", categoryName: "ケースファン", part: fan, qty: 3, sum: false },
    { defName: "ケースファン2", categoryName: "ケースファン", part: fan, qty: 1, sum: false },
  ],
};
const R = makeResolver(input);

describe("部品の値", () => {
  it("書き方と数（合計で書く種類・個数を添える種類）", () => {
    expect(partProp(ram, null, 2, true)).toBe("16GB");
    expect(partProp(ram, "code", 2, true)).toBe("16");
    expect(partProp(ram, "単体", 2, true)).toBe("8GB");
    expect(partProp(fan, "title", 3, false)).toBe("120mmファン×3");
    expect(partProp(fan, "code", 3, false)).toBe("F12x3");
    expect(partProp(fan, "数量", 3, false)).toBe("3");
    expect(partProp(cpu, "amazon", 1, false)).toBe("AMD Ryzen 7 5700X");
    expect(qtyText("1.5TB", 2)).toBe("3TB");
  });
  it("名前から読み取る値", () => {
    expect(derivedProp(cpu, "ベーススピード", 1, false)).toBe("3.4");
    expect(derivedProp(cpu, "ソケット", 1, false)).toBe("Socket AM4");
    expect(derivedProp(cpu, "ファミリー", 1, false)).toBe("Ryzen 7");
    expect(derivedProp(cpu, "メーカー", 1, false)).toBe("AMD");
    expect(derivedProp(gpu, "容量", 1, false)).toBe("12");
    expect(derivedProp(gpu, "規格", 1, false)).toBe("GDDR7");
    expect(derivedProp(ram, "容量", 2, true)).toBe("16");
    expect(partProp(P("RX 580", "RX 580", "RX580"), "容量", 1, false)).toBeNull(); // 4GB と 8GB があるので決めない
    expect(partProp(P("X", "X", "X", { attrs: { 容量: "24" } }), "容量", 1, false)).toBe("24");
  });
});

describe("型", () => {
  it("項目・枠の名前・種類の名前・シリーズの値", () => {
    expect(R("ケースファン")).toBe("120mmファン×3"); // 種類の名前は1つ目の枠
    expect(R("ケースファン2")).toBe("120mmファン");
    expect(R("保証")).toBe("2年");
    expect(R("特典")).toBe("延長保証");
    expect(R("ブランド")).toBe("DUMMY");
    expect(R("ない項目")).toBeNull();
    const t = renderTpl("ゲーミングPC {シリーズ}  {CPU} {グラボ} {メモリ}メモリ {SSD}SSD", R);
    expect(t).toEqual({ text: "ゲーミングPC Vistaシリーズ Ryzen 7 5700X RTX 5070 16GBメモリ SSD", missing: ["SSD"] });
  });
  it("SKU の型：空の項目で -- にしない。シリーズコードを2つ並べない。親 SKU", () => {
    expect(skuFromTpl(series.skuTpl, R, "V5")).toBe("ZC-V5R75700X-5070");
    expect(skuFromTpl("{シリーズコード}-{SSD.code}-{グラボ.code}", R, "V5")).toBe("V5-5070");
    expect(skuFromTpl("{シリーズコード}-{シリーズコード}-{メモリ.code}", R, "V5")).toBe("V5-16");
    expect(autoParentSku("V5", series.skuTpl)).toBe("ZC-V5-PARENT");
    expect(autoParentSku("", series.skuTpl)).toBe("");
  });
});

describe("説明文", () => {
  const st = { bulletLimit: 500, highlightLimit: 125, bodyLimit: 2000, bodyBreak: "br" as const };
  const known = (k: string) => ["CPU", "グラボ", "メモリ", "SSD", "特長", "ケースファン", "ケースファン1", "ケースファン2"].includes(k.split(".")[0]);
  it("[ … ] は空なら消える。特長。改行は <br>", () => {
    const d = descView(
      { bullets: ["【特長】{特長}", "【スペック】CPU: {CPU}[ / SSD: {SSD}] / メモリ: {メモリ}", "【保証】{保証}", "", ""], highlight: "{CPU} / {グラボ} 搭載。", body: "{特長}\n\n■ スペック\n{CPU}\n[{SSD}]" },
      R,
      known,
      "{グラボ}で快適に遊べる",
      st,
    );
    expect(d.bullets).toEqual(["【特長】RTX 5070で快適に遊べる", "【スペック】CPU: Ryzen 7 5700X / メモリ: 16GB", "【保証】2年", "", ""]);
    expect(d.highlight).toBe("Ryzen 7 5700X / RTX 5070 搭載。");
    expect(d.body).toBe("RTX 5070で快適に遊べる<br><br>■ スペック<br>Ryzen 7 5700X");
    expect(d.issues).toEqual([]);
  });
  it("注意：特長が空、知らない項目、文字数、記号、余った「/」、箇条書きが少ない", () => {
    const d = descView({ bullets: ["【特長】{特長}", "{CPUX} ™ /", "", "", ""], highlight: "x".repeat(130), body: "" }, R, known, "", st);
    expect(d.issues.map((i) => i.code)).toEqual(["feat", "token", "hlen", "sym", "sep", "bfew"]);
    expect(descView({ bullets: [], highlight: "", body: "" }, R, known, "", st).empty).toBe(true);
  });
  it("タイトルと SKU", () => {
    const count = new Map([["DUP-1", 2]]);
    expect(titleSkuIssues({ sku: "OK-1", title: "a".repeat(80), titleMissing: [] }, count, 75).map((i) => i.code)).toEqual(["titlelen"]);
    expect(titleSkuIssues({ sku: "DUP-1", title: "t", titleMissing: ["SSD"] }, count, 75).map((i) => i.code)).toEqual(["skudup", "title"]);
    expect(titleSkuIssues({ sku: "全角", title: "t", titleMissing: [] }, count, 75).map((i) => i.code)).toEqual(["skuchar"]);
    expect(titleSkuIssues({ sku: "", title: "t", titleMissing: [] }, count, 75).map((i) => i.code)).toEqual(["sku"]);
  });
});
