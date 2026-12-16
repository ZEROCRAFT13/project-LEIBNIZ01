// 子の構成から機種の構成表を作る決め方（DB なし。データはすべて作ったダミー）
import { describe, expect, it } from "vitest";
import { planSlotChanges, resolveComposition, skuNameFor, skuSlotsFor, type CompCategory, type CompPart, type CompSeries } from "./composition-calc";
import { suggestPartModels } from "./part-match-calc";

const categories: CompCategory[] = [
  { key: "case", name: "ケース", partCategory: "case", maxQty: 1, slots: 1 },
  { key: "gpu", name: "グラボ", partCategory: "gpu", maxQty: 1, slots: 1 },
  { key: "cpu", name: "CPU", partCategory: "cpu", maxQty: 1, slots: 1 },
  { key: "ram", name: "メモリ", partCategory: "memory", maxQty: 4, slots: 1 },
  { key: "mb", name: "マザーボード", partCategory: "motherboard", maxQty: 1, slots: 1 },
  { key: "psu", name: "電源", partCategory: "psu", maxQty: 1, slots: 1 },
  { key: "fan", name: "ケースファン", partCategory: "fan", maxQty: 9, slots: 2 },
  { key: "os", name: "OS", partCategory: "os", maxQty: 1, slots: 1 },
];
const P = (id: number, key: string, name: string, categoryKey: string): [number, CompPart] => [id, { id, key, name, categoryKey }];
const parts = new Map<number, CompPart>([
  P(1, "bk", "ブラック", "case"),
  P(2, "g60", "RTX 5060", "gpu"),
  P(3, "g70", "RTX 5070", "gpu"),
  P(4, "c57", "Ryzen 7 5700X", "cpu"),
  P(5, "c77", "Ryzen 7 7700", "cpu"),
  P(6, "r16", "DDR4 16GB", "ram"),
  P(7, "b550", "B550", "mb"),
  P(8, "b650", "B650", "mb"),
  P(9, "p650", "650W", "psu"),
  P(10, "p750", "750W", "psu"),
  P(11, "fan", "120mm ファン", "fan"),
  P(12, "w11", "Windows 11 Home", "os"),
]);
const series: CompSeries = {
  name: "ダミー",
  axes: [
    { id: 101, key: "aC", name: "ケース", categoryKey: "case" },
    { id: 102, key: "aG", name: "グラボ", categoryKey: "gpu" },
    { id: 103, key: "aP", name: "CPU", categoryKey: "cpu" },
    { id: 104, key: "aR", name: "メモリ", categoryKey: "ram" },
  ],
  fixed: [
    { slotKey: "mb", partId: 7, qty: 1 },
    { slotKey: "psu", partId: 9, qty: 1 },
    { slotKey: "fan", partId: 11, qty: 3 },
    { slotKey: "os", partId: 12, qty: 1 },
  ],
  rules: [
    { key: "r1", conds: [{ axis: "aP", parts: ["c77"] }], type: "slot", slot: "mb", part: "b650", qty: null, label: "", amount: 0 },
    { key: "r2", conds: [{ axis: "aG", parts: ["g70"] }], type: "slot", slot: "psu", part: "p750", qty: null, label: "", amount: 0 },
    { key: "r3", conds: [{ axis: "aP", parts: ["c57"] }, { axis: "aG", parts: ["g70"] }], type: "exclude", slot: null, part: null, qty: null, label: "", amount: 0 },
  ],
};
const child = (gpu: number, cpu: number, overrides = {}) => ({
  sel: [
    { axisId: 101, partId: 1, qty: 1 },
    { axisId: 102, partId: gpu, qty: 1 },
    { axisId: 103, partId: cpu, qty: 1 },
    { axisId: 104, partId: 6, qty: 2 },
  ],
  overrides,
});
const slotsOf = (r: ReturnType<typeof resolveComposition>) => r.slots.map((s) => `${s.slotKey}=${parts.get(s.partId)!.name}${s.qty > 1 ? `x${s.qty}` : ""}`);

describe("子の構成の中身", () => {
  it("項目の値 → 固定の部品 → ルールの差し替え", () => {
    const r = resolveComposition(categories, parts, series, child(2, 5));
    expect(r.excluded).toBe(false);
    expect(slotsOf(r)).toEqual(["axis:aC=ブラック", "axis:aG=RTX 5060", "axis:aP=Ryzen 7 7700", "axis:aR=DDR4 16GBx2", "mb=B650", "psu=650W", "fan=120mm ファンx3", "os=Windows 11 Home"]);
    expect(slotsOf(resolveComposition(categories, parts, series, child(3, 5)))).toContain("psu=750W");
  });
  it("組み合わせ不可・この構成だけの指定・足りない項目", () => {
    expect(resolveComposition(categories, parts, series, child(3, 4)).excluded).toBe(true);
    const r = resolveComposition(categories, parts, series, child(2, 4, { fx: { os: "-", "fan~2": "fan" }, fq: { fan: 2 } }));
    expect(slotsOf(r)).toEqual(["axis:aC=ブラック", "axis:aG=RTX 5060", "axis:aP=Ryzen 7 5700X", "axis:aR=DDR4 16GBx2", "mb=B550", "psu=650W", "fan=120mm ファンx2", "fan~2=120mm ファン"]);
    const miss = resolveComposition(categories, parts, series, { sel: [{ axisId: 101, partId: 1, qty: 1 }], overrides: {} });
    expect(miss.missingAxes).toEqual(["グラボ", "CPU", "メモリ"]);
  });
});

describe("機種の構成表", () => {
  const r = resolveComposition(categories, parts, series, child(2, 4, { fx: { "fan~2": "fan" } }));
  const models = new Map([
    [2, [902, 901]],
    [7, [907]],
  ]);
  const slots = skuSlotsFor(r.slots, categories, models);
  it("枠の名前と並び（同じ種類の2つ目は _2）。型番はひもづけたもの。最後に自由枠", () => {
    expect(slots.map((s) => `${s.slot}:${s.category}:${s.qty}:${s.options.join("/")}`)).toEqual([
      "CPU:cpu:1:", "GPU:gpu:1:901/902", "MB:motherboard:1:907", "MEMORY:memory:2:", "PSU:psu:1:", "CASE:case:1:", "FAN:fan:3:", "FAN_2:fan:1:", "OS:os:1:", "EXTRA:other:5:",
    ]);
    expect(slots.at(-1)).toMatchObject({ required: false, anyPart: true });
    expect(skuNameFor("ダミー", r.slots, parts)).toBe("ダミー ブラック / RTX 5060 / Ryzen 7 5700X / DDR4 16GB×2");
  });
  it("差分：同じ名前の枠は残し、数と型番だけ直す。型番のない枠は今の型番を残す", () => {
    const current = [
      { id: 1, slot: "CPU", category: "cpu", qty: 1, required: true, anyPart: false, options: [500] },
      { id: 2, slot: "GPU", category: "gpu", qty: 1, required: true, anyPart: false, options: [901, 999] },
      { id: 3, slot: "MEMORY", category: "memory", qty: 1, required: true, anyPart: false, options: [] },
      { id: 4, slot: "SSD", category: "ssd", qty: 1, required: true, anyPart: false, options: [] },
    ];
    const ch = planSlotChanges(current, slots);
    expect(ch.remove.map((s) => s.slot)).toEqual(["SSD"]);
    expect(ch.add.map((s) => s.slot)).toEqual(["MB", "PSU", "CASE", "FAN", "FAN_2", "OS", "EXTRA"]);
    expect(ch.update).toEqual([{ id: 3, slot: "MEMORY", qty: 2, required: true }]);
    expect(ch.options).toEqual([{ id: 2, slot: "GPU", add: [902], remove: [999] }]); // CPU は型番がひもづいていないので 500 を残す
    expect(planSlotChanges(slots.map((s, i) => ({ id: i, ...s })), slots).same).toBe(true);
  });
});

describe("型番の候補", () => {
  const M = (id: number, category: string, maker: string, modelNo: string, name: string) => ({ id, category, maker, modelNo, name });
  const models = [
    M(1, "gpu", "MSI", "RTX 5060 VENTUS", "GeForce RTX 5060 8G"),
    M(2, "gpu", "ASUS", "DUAL-RTX5060TI", "RTX 5060 Ti 16G"),
    M(3, "motherboard", "ASRock", "B550M Pro4", "B550M Pro4"),
    M(4, "motherboard", "MSI", "B550 GAMING", "B550 GAMING PLUS"),
    M(5, "memory", "Crucial", "CT2K8G4DFRA32A", "DDR4-3200 16 GB (8GB×2)"),
    M(6, "memory", "Crucial", "CT2K16G4", "DDR4-3200 32GB (16GB×2)"),
    M(7, "psu", "玄人志向", "KRPW-BK650W", "650W 80PLUS BRONZE"),
    M(8, "os", "Microsoft", "KW9-00660", "Windows 11 Home DSP"),
  ];
  it("決まった読み方と、英数字のかたまり", () => {
    expect(suggestPartModels({ name: "RTX 5060" }, "gpu", models)).toEqual([1]);
    expect(suggestPartModels({ name: "B550 (AM4)" }, "motherboard", models)).toEqual([]); // AM4 がどちらにも書かれていない
    expect(suggestPartModels({ name: "B550" }, "motherboard", models)).toEqual([4]); // B550M は別の型番
    expect(suggestPartModels({ name: "DDR4 16GB" }, "memory", models)).toEqual([5, 6]); // 32GB(16GB×2) も候補に出る（人が選ぶ）
    expect(suggestPartModels({ name: "650W BRONZE" }, "psu", models)).toEqual([7]);
    expect(suggestPartModels({ name: "Windows 11 Home" }, "os", models)).toEqual([8]);
    expect(suggestPartModels({ name: "ブラック" }, "case", models)).toEqual([]);
  });
});
