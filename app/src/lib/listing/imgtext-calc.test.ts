// 商品画像の文言の入力を確かめて、保存する形にする
import { describe, expect, it } from "vitest";
import { genView } from "@/lib/listing/imagegen-calc";
import { parsePartImage, parseSeriesGen, parseSharedGen, partImagePatch, partImageView, seriesGenView } from "@/lib/listing/imgtext-calc";

const base = () => ({
  on: true,
  slots: { main: "MAIN", hero: "PT01", cpu: "PT02", gpu: "", spec: "PT04" },
  seriesText: "",
  heroLines: "見出し1\r\n見出し2",
  heroRows: [{ k: "CPU", v: "{CPU}" }, { k: "", v: "  " }],
  heroScale: "110",
  heroCut: false,
  model: "{sku}",
  specTitle: "",
  specRows: [{ k: "保証", v: "{保証}", sub: "" }, { k: "", v: "", sub: "" }],
  specNotes: "",
});

describe("シリーズの画像の文言", () => {
  it("空の行を落とし、改行と数をそろえる", () => {
    const r = parseSeriesGen(base());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.heroRows).toEqual([{ k: "CPU", v: "{CPU}" }]);
    expect(r.value.specRows).toEqual([{ k: "保証", v: "{保証}", sub: "" }]);
    expect(r.value.heroLines).toBe("見出し1\n見出し2");
    expect(r.value.heroScale).toBe(110);
    expect(r.value.heroCut).toBe(false);
    expect(r.value.slots.gpu).toBe("");
  });

  it("位置の重なり・ない位置・範囲の外・1行の欄の改行は止める", () => {
    expect(parseSeriesGen({ ...base(), slots: { ...base().slots, cpu: "PT01" } })).toEqual({ ok: false, message: "位置 PT01 に2つの画像を置いています。" });
    expect(parseSeriesGen({ ...base(), slots: { ...base().slots, cpu: "PT09" } }).ok).toBe(false);
    expect(parseSeriesGen({ ...base(), heroScale: "150" })).toEqual({ ok: false, message: "ヒーローのケースの大きさは80〜140で入れてください。" });
    expect(parseSeriesGen({ ...base(), heroScale: "1.5" }).ok).toBe(false);
    expect(parseSeriesGen({ ...base(), heroRows: [{ k: "CPU", v: "a\nb" }] })).toEqual({ ok: false, message: "ヒーローの表の1行目の値は1行で入れてください。" });
    expect(parseSeriesGen({ ...base(), heroRows: Array.from({ length: 13 }, () => ({ k: "a", v: "b" })) }).ok).toBe(false);
    expect(parseSeriesGen(null).ok).toBe(true); // 中身がなければ空の設定（on は false）
  });

  it("空の数は既定のまま、保存した形で genView が読める", () => {
    const r = parseSeriesGen({ ...base(), heroScale: "" });
    if (!r.ok) throw new Error(r.message);
    expect(r.value.heroScale).toBe("");
    const v = genView({
      gen: r.value,
      imageShared: {},
      seriesName: "ダミー",
      sku: "DM-1",
      resolve: (k) => ({ CPU: "Ryzen 7 5700X", 保証: "1年", sku: "DM-1" })[k] ?? null,
      known: () => true,
      parts: [{ key: "ケース", name: "黒", code: "BK", partCategory: "case", image: { photo: "p.png" } }],
      hasPhoto: () => true,
    })!;
    const hero = v.items.find((i) => i.kind === "hero")!;
    expect(hero.slot).toBe("PT01");
    expect(hero.data.lines).toEqual(["見出し1", "見出し2"]);
    expect(hero.data.rows).toEqual([["CPU", "Ryzen 7 5700X"]]);
    expect(hero.data.scale).toBe(120);
    expect(v.items.some((i) => i.kind === "gpu")).toBe(false);
  });

  it("画面の初期値：ない欄は genView の既定と同じ", () => {
    const v = seriesGenView({ on: true, heroScale: "130" });
    expect(v.slots).toEqual({ main: "MAIN", hero: "PT01", cpu: "PT02", gpu: "PT03", spec: "PT04" });
    expect(v.model).toBe("{sku}");
    expect(v.heroScale).toBe(130);
    expect(v.heroCut).toBe(true);
  });
});

describe("共通の文言", () => {
  it("ゲーム3つ・見出し4つにそろえる", () => {
    const r = parseSharedGen({ games: [{ game: "ゲームA", cond: "WQHD" }], gpuNotes: "注1\n注2", cpuSpecs: ["コア数"] });
    expect(r).toEqual({
      ok: true,
      value: { games: [{ game: "ゲームA", cond: "WQHD" }, { game: "", cond: "" }, { game: "", cond: "" }], gpuNotes: "注1\n注2", cpuSpecs: ["コア数", "", "", ""] },
    });
    expect(parseSharedGen({ games: [{ game: "x".repeat(61) }] }).ok).toBe(false);
  });
});

describe("出品用の部品の画像の文言", () => {
  it("種類ごとの欄だけ。数は範囲を確かめる", () => {
    expect(parsePartImage("case", { size: "1500", model: "x" })).toEqual({ ok: true, value: { kind: "case", size: 1500 } });
    expect(parsePartImage("case", { size: "700" }).ok).toBe(false);
    const g = parsePartImage("gpu", { brand: "", name: "RTX 5070 12GB", suffix: "搭載", fps: ["１４４", "", 90] });
    expect(g).toEqual({ ok: true, value: { kind: "gpu", brand: "", name: "RTX 5070 12GB", suffix: "搭載", fps: [144, "", 90] } });
    expect(parsePartImage("gpu", { fps: ["0"] })).toEqual({ ok: false, message: "ゲーム1の fpsは1〜999で入れてください。" });
    expect(parsePartImage("gpu", { fps: ["abc"] }).ok).toBe(false);
    const c = parsePartImage("cpu", { model: "AMD Ryzen 7", num: "5700X", specs: ["8", "16"], pz: "150" });
    expect(c.ok && c.value.kind === "cpu" && c.value.specs).toEqual(["8", "16", "", ""]);
    expect(parsePartImage("cpu", { pz: "50" }).ok).toBe(false);
    expect(parsePartImage("cpu", { model: "a\nb" }).ok).toBe(false);
    expect(parsePartImage("ssd", {})).toEqual({ ok: false, message: "この部品には画像の文言がありません。" });
  });

  it("保存する形に kind と写真は入らない。初期値は保存した値から", () => {
    const r = parsePartImage("gpu", { photo: "x.png", fps: ["120"] });
    if (!r.ok) throw new Error(r.message);
    const p = partImagePatch(r.value);
    expect(p).not.toHaveProperty("kind");
    expect(p).not.toHaveProperty("photo");
    expect(partImageView("gpu", { photo: "x.png", fps: [120, "90"] })).toEqual({ kind: "gpu", brand: "", name: "", suffix: "搭載", fps: [120, 90, ""] });
    expect(partImageView("ssd", {})).toBeNull();
  });
});
