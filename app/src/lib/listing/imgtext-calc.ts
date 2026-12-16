// 商品画像の文言（シリーズの画像の設定・共通の設定・出品用の部品の画像の情報）を、画面の入力から保存する形にする。
// DB を使わないので、そのままテストできる。数の範囲は genView（imagegen-calc.ts）が使う範囲にそろえる。
//   ・空の数は「既定」（genView が既定の値を使う）として空のまま残す
//   ・写真（photo）はここでは変えない（素材から選ぶ画面で変える）

import { GEN_KINDS, SLOTS, type GenKind } from "@/lib/listing/imagegen-calc";

type Obj = Record<string, unknown>;
type Out<T> = { ok: true; value: T } | { ok: false; message: string };

export const IMGTEXT_LIMIT = { line: 200, multi: 1000, heroRows: 12, specRows: 30 } as const;

const obj = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const s = (v: unknown) => (v == null ? "" : String(v)).replace(/\r\n?/g, "\n");

class Bad extends Error {}
const text = (v: unknown, label: string, max: number = IMGTEXT_LIMIT.line, multi = false) => {
  const t = s(v);
  if (!multi && t.includes("\n")) throw new Bad(`${label}は1行で入れてください。`);
  if (t.length > max) throw new Bad(`${label}は${max.toLocaleString("ja-JP")}文字までです。`);
  return t;
};
/** 空 ＝ 既定。数なら整数で範囲の中 */
const int = (v: unknown, label: string, min: number, max: number): number | "" => {
  const t = s(v).normalize("NFKC").replace(/[,\s]/g, "");
  if (t === "") return "";
  if (!/^\d+$/.test(t)) throw new Bad(`${label}は整数で入れてください。`);
  const n = Number(t);
  if (n < min || n > max) throw new Bad(`${label}は${min}〜${max}で入れてください。`);
  return n;
};
const wrap = <T>(f: () => T): Out<T> => {
  try {
    return { ok: true, value: f() };
  } catch (e) {
    if (e instanceof Bad) return { ok: false, message: e.message };
    throw e;
  }
};

/** シリーズの画像の設定（series.image_gen）。on・位置・見出し・表の行・型番・注記 */
export type SeriesGenInput = {
  on: boolean;
  slots: Record<GenKind, string>;
  seriesText: string;
  heroLines: string;
  heroRows: { k: string; v: string }[];
  heroScale: number | "";
  heroCut: boolean;
  model: string;
  specTitle: string;
  specRows: { k: string; v: string; sub: string }[];
  specNotes: string;
};

export function parseSeriesGen(raw: unknown): Out<SeriesGenInput> {
  return wrap(() => {
    const r = obj(raw);
    const slots0 = obj(r.slots);
    const slots = {} as Record<GenKind, string>;
    const used = new Map<string, GenKind>();
    for (const k of GEN_KINDS) {
      const v = s(slots0[k]).trim();
      if (v !== "" && !(SLOTS as readonly string[]).includes(v)) throw new Bad("画像の位置が正しくありません。");
      if (v && used.has(v)) throw new Bad(`位置 ${v} に2つの画像を置いています。`);
      if (v) used.set(v, k);
      slots[k] = v;
    }
    const heroRows0 = arr(r.heroRows);
    const specRows0 = arr(r.specRows);
    if (heroRows0.length > IMGTEXT_LIMIT.heroRows) throw new Bad(`ヒーローの表は${IMGTEXT_LIMIT.heroRows}行までです。`);
    if (specRows0.length > IMGTEXT_LIMIT.specRows) throw new Bad(`スペック表は${IMGTEXT_LIMIT.specRows}行までです。`);
    // 見出しも値も空の行は落とす
    const heroRows = heroRows0
      .map((x, i) => ({ k: text(obj(x).k, `ヒーローの表の${i + 1}行目の見出し`, 40), v: text(obj(x).v, `ヒーローの表の${i + 1}行目の値`) }))
      .filter((x) => x.k.trim() || x.v.trim());
    const specRows = specRows0
      .map((x, i) => ({
        k: text(obj(x).k, `スペック表の${i + 1}行目の見出し`, 40),
        v: text(obj(x).v, `スペック表の${i + 1}行目の値`, 400),
        sub: text(obj(x).sub, `スペック表の${i + 1}行目の小さい字`),
      }))
      .filter((x) => x.k.trim() || x.v.trim() || x.sub.trim());
    return {
      on: r.on === true,
      slots,
      seriesText: text(r.seriesText, "シリーズ名の表示", 60),
      heroLines: text(r.heroLines, "ヒーローの見出し", 300, true),
      heroRows,
      heroScale: int(r.heroScale, "ヒーローのケースの大きさ", 80, 140),
      heroCut: r.heroCut !== false,
      model: text(r.model, "スペック表の型番"),
      specTitle: text(r.specTitle, "スペック表の題", 60),
      specRows,
      specNotes: text(r.specNotes, "スペック表の注記", IMGTEXT_LIMIT.multi, true),
    };
  });
}

/** 共通の設定（settings.image_shared.gen）。測定するゲーム3つ・注記・CPU の仕様の見出し4つ */
export type SharedGenInput = { games: { game: string; cond: string }[]; gpuNotes: string; cpuSpecs: string[] };

export function parseSharedGen(raw: unknown): Out<SharedGenInput> {
  return wrap(() => {
    const r = obj(raw);
    return {
      games: [0, 1, 2].map((i) => ({ game: text(obj(arr(r.games)[i]).game, `ゲーム${i + 1}の名前`, 60), cond: text(obj(arr(r.games)[i]).cond, `ゲーム${i + 1}の条件`, 100) })),
      gpuNotes: text(r.gpuNotes, "グラボ紹介の注記", IMGTEXT_LIMIT.multi, true),
      cpuSpecs: [0, 1, 2, 3].map((i) => text(arr(r.cpuSpecs)[i], `CPU の仕様の見出し${i + 1}`, 30)),
    };
  });
}

/** 出品用の部品の画像の情報（listing_parts.image）。種類ごとに使う欄だけ。photo は含めない */
export type PartImageInput =
  | { kind: "case"; size: number | "" }
  | { kind: "cpu"; model: string; num: string; h: string; body: string; specs: string[]; note: string; px: number | ""; py: number | ""; pz: number | "" }
  | { kind: "gpu"; brand: string; name: string; suffix: string; fps: (number | "")[] };

export function parsePartImage(partCategory: string, raw: unknown): Out<PartImageInput> {
  return wrap(() => {
    const r = obj(raw);
    if (partCategory === "case") return { kind: "case" as const, size: int(r.size, "メイン画像のケースの大きさ", 800, 1600) };
    if (partCategory === "cpu")
      return {
        kind: "cpu" as const,
        model: text(r.model, "CPU の名前", 60),
        num: text(r.num, "CPU の型番", 100, true),
        h: text(r.h, "見出し", 200, true),
        body: text(r.body, "本文", 600, true),
        specs: [0, 1, 2, 3].map((i) => text(arr(r.specs)[i], `仕様${i + 1}`, 40)),
        note: text(r.note, "注記", 200),
        px: int(r.px, "写真の横の位置", 0, 100),
        py: int(r.py, "写真の縦の位置", 0, 100),
        pz: int(r.pz, "写真の拡大", 100, 400),
      };
    if (partCategory === "gpu") {
      const suffix = text(r.suffix, "名前のあとの文字", 20);
      return {
        kind: "gpu" as const,
        brand: text(r.brand, "ブランド", 40),
        name: text(r.name, "グラボの名前", 60),
        suffix,
        fps: [0, 1, 2].map((i) => int(arr(r.fps)[i], `ゲーム${i + 1}の fps`, 1, 999)),
      };
    }
    throw new Bad("この部品には画像の文言がありません。");
  });
}

/** 保存する形（kind を外す）。既存の image に重ねる（photo などはそのまま残る） */
export function partImagePatch(p: PartImageInput): Obj {
  const rest: Obj = { ...p };
  delete rest.kind;
  return rest;
}

/** 画面の初期値：保存してある image から、種類ごとの欄を取り出す（ない欄は空） */
export function partImageView(partCategory: string, image: Obj): PartImageInput | null {
  const i = obj(image);
  const n = (v: unknown): number | "" => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : "");
  if (partCategory === "case") return { kind: "case", size: n(i.size) };
  if (partCategory === "cpu")
    return {
      kind: "cpu",
      model: s(i.model),
      num: s(i.num),
      h: s(i.h),
      body: s(i.body),
      specs: [0, 1, 2, 3].map((k) => s(arr(i.specs)[k])),
      note: s(i.note),
      px: n(i.px),
      py: n(i.py),
      pz: n(i.pz),
    };
  if (partCategory === "gpu") return { kind: "gpu", brand: s(i.brand), name: s(i.name), suffix: i.suffix == null ? "搭載" : s(i.suffix), fps: [0, 1, 2].map((k) => n(arr(i.fps)[k])) };
  return null;
}

/** 画面の初期値：シリーズの image_gen から（ない欄は genView の既定と同じ値） */
export function seriesGenView(gen: Obj): SeriesGenInput {
  const g = obj(gen);
  const slots0 = { main: "MAIN", hero: "PT01", cpu: "PT02", gpu: "PT03", spec: "PT04", ...obj(g.slots) } as Obj;
  return {
    on: g.on === true,
    slots: Object.fromEntries(GEN_KINDS.map((k) => [k, s(slots0[k])])) as Record<GenKind, string>,
    seriesText: s(g.seriesText),
    heroLines: s(g.heroLines),
    heroRows: arr(g.heroRows).map((x) => ({ k: s(obj(x).k), v: s(obj(x).v) })),
    heroScale: typeof g.heroScale === "number" ? g.heroScale : typeof g.heroScale === "string" && /^\d+$/.test(g.heroScale) ? Number(g.heroScale) : "",
    heroCut: g.heroCut !== false,
    model: g.model == null ? "{sku}" : s(g.model),
    specTitle: s(g.specTitle),
    specRows: arr(g.specRows).map((x) => ({ k: s(obj(x).k), v: s(obj(x).v), sub: s(obj(x).sub) })),
    specNotes: s(g.specNotes),
  };
}
