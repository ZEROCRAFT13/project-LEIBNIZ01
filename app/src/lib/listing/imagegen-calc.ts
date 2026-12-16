// 出品台帳の商品画像の中身を決める（台帳の genView・genPlan・genDefaults・imagesFor と同じ決め方）。DB を使わないので、そのままテストできる。
//   ・画像は5種類：メイン（白背景）・ヒーロー・CPU 紹介・グラボ紹介・スペック表。どの位置（MAIN・PT01…）に置くかはシリーズの設定
//   ・ファイル名は「種類_対象_内容の要約.jpg」。中身（データ）が変われば名前も変わる（同じ内容は1枚にまとめる）
//   ・描くのは画面（ブラウザ）。ここは描くデータと、足りない入力だけを決める
//   ・写真は「素材」（基幹システムに上げた写真）の名前で指す。台帳の写真（台帳の中の ID）は移せないので、足りないものとして知らせる

import { DESC_RE, type Resolver } from "@/lib/listing/tpl-calc";

export const SLOTS = ["MAIN", "PT01", "PT02", "PT03", "PT04", "PT05", "PT06", "PT07", "PT08"] as const;
export type GenKind = "main" | "hero" | "cpu" | "gpu" | "spec";
export const GEN_KINDS: GenKind[] = ["main", "hero", "cpu", "gpu", "spec"];
export const GEN_NAMES: Record<GenKind, string> = { main: "メイン（白背景）", hero: "ヒーロー", cpu: "CPU紹介", gpu: "グラボ紹介", spec: "スペック表" };
const GEN_VER: Record<GenKind, number> = { main: 1, hero: 2, cpu: 1, gpu: 1, spec: 1 };
const GEN_SLOTS0: Record<GenKind, string> = { main: "MAIN", hero: "PT01", cpu: "PT02", gpu: "PT03", spec: "PT04" };

/** 台帳と同じ要約（djb2 → 36進数） */
export function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}
const num = (v: unknown): number | null => {
  if (v === "" || v == null) return null;
  const n = Number(String(v).normalize("NFKC").replace(/[,\s¥円]/g, ""));
  return Number.isFinite(n) ? n : null;
};
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown) => (v == null ? "" : String(v));
const lines = (t: unknown) =>
  str(t)
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);

/** 共通の設定（どのシリーズでも同じ）：測定するゲーム3つ・注記・CPU の仕様の見出し4つ */
export function genShared(imageShared: Obj) {
  const g = obj(imageShared.gen);
  const games = [0, 1, 2].map((i) => ({ game: "", cond: "", ...(obj((g.games as unknown[] | undefined)?.[i]) as { game?: string; cond?: string }) }));
  return {
    games,
    gpuNotes: g.gpuNotes == null ? "※社内での測定を基にした結果であり、すべての環境での動作・性能を保証するものではありません。" : str(g.gpuNotes),
    cpuSpecs: [0, 1, 2, 3].map((i) => str(((g.cpuSpecs as unknown[] | undefined) ?? ["コア数", "スレッド数", "最大クロック", "内蔵グラフィックス"])[i] ?? "")),
  };
}

const cleanName = (t: string) => t.normalize("NFKC").replace(/[®™]/g, "").replace(/\s+/g, " ").trim();
export function autoCpuText(name: string): { model: string; num: string } {
  const t = cleanName(name);
  const m = /^(.*?)[\s-]*(\d{3,5}[A-Za-z0-9]*)\s*(.*)$/.exec(t);
  const head = (m ? m[1] : t).replace(/^(AMD|Intel)\s+/i, "").trim();
  const vendor = /ryzen|athlon/i.test(t) ? "AMD" : /core|pentium|celeron/i.test(t) ? "Intel" : "";
  return { model: [vendor, head].filter(Boolean).join(" "), num: m ? [m[2], m[3].trim()].filter(Boolean).join("\n") : t };
}
export function autoGpuText(name: string): { brand: string; name: string } {
  const t = cleanName(name);
  const m = /(RTX|GTX|RX|ARC)\s*-?\s*([A-Z]?\d{3,4})\s*(Ti\s*SUPER|SUPER|Ti|XT)?/i.exec(t);
  if (!m) return { brand: "", name: t };
  const fam = m[1].toUpperCase();
  const suf = (m[3] || "").replace(/\s+/g, " ").replace(/ti/i, "Ti").replace(/super/i, "SUPER").replace(/xt/i, "XT");
  const vram = /(\d{1,2})\s*GB/i.exec(t.slice(m.index + m[0].length))?.[1];
  const nm = [fam === "ARC" ? "" : fam, m[2].toUpperCase(), suf, vram ? `${vram}GB` : ""].filter(Boolean).join(" ");
  return { brand: fam === "RX" ? "AMD Radeon" : fam === "ARC" ? "Intel Arc" : "NVIDIA GeForce", name: nm };
}

/** 1行の型を値にする。[ … {項目} … ] は中の項目が空なら消える。empty ＝ 外で空だった項目、unknown ＝ 知らない項目 */
export function tplLine(t: string, resolve: Resolver, known: (k: string) => boolean): { text: string; empty: string[]; unknown: string[] } {
  const empty: string[] = [];
  const unknown: string[] = [];
  const fill = (text: string, opt: boolean) => {
    let miss = false;
    const out = text.replace(/\{([^{}\n]+)\}/g, (_m, key: string) => {
      key = key.trim();
      const x = resolve(key);
      if (x == null || x === "") {
        miss = true;
        if (!known(key)) unknown.push(key);
        else if (!opt) empty.push(key);
        return "";
      }
      return x;
    });
    return { text: out, miss };
  };
  const text = str(t).replace(DESC_RE, (_m, inner: string | undefined, key: string | undefined) => {
    if (inner != null) {
      const o = fill(inner, true);
      return o.miss ? "" : o.text;
    }
    return fill(`{${key}}`, false).text;
  });
  return { text: text.replace(/[ \t　]{2,}/g, " ").trim(), empty, unknown };
}

export type GenPart = { key: string; name: string; code: string; partCategory: string; image: Obj };
export type GenItem = { kind: GenKind; slot: string; stem: string; name: string; who: string; data: Obj; need: string[]; warn: string[]; ok: boolean };

export type GenInput = {
  gen: Obj; // シリーズの画像の設定
  imageShared: Obj; // 共通の設定（gen・logo）
  seriesName: string;
  sku: string;
  resolve: Resolver; // {sku} {title} を含む
  known: (k: string) => boolean;
  parts: GenPart[]; // この構成の部品（項目の部品、固定の部品の順）
  /** その写真（素材の名前）があるか。'builtin:…' は台帳の見本（ここにはない） */
  hasPhoto: (ref: string) => boolean;
};

/** 1つの構成の画像。items と、入力がそろった画像の位置 → ファイル名 */
export function genView(v: GenInput): { items: GenItem[]; files: Record<string, string> } | null {
  const g = v.gen;
  if (!g || g.on !== true) return null;
  const sh = genShared(v.imageShared);
  const slots = { ...GEN_SLOTS0, ...(obj(g.slots) as Record<string, string>) };
  const pk = (kind: string) => v.parts.find((p) => p.partCategory === kind) ?? null;
  const pCase = pk("case");
  const pCpu = pk("cpu");
  const pGpu = pk("gpu");
  const safe = (t: string) => t.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  const pcode = (p: GenPart | null) => (p ? safe(p.code) || `p${hash(p.key)}` : "");
  const photoNeed = (ref: string, label: string, need: string[]) => {
    if (!ref) need.push(label);
    else if (!v.hasPhoto(ref)) need.push(`${label}（台帳の写真は移せないので、素材に上げて選び直す）`);
  };
  const lg = obj(obj(v.imageShared).logo);
  const items: GenItem[] = [];
  const files: Record<string, string> = {};
  const add = (kind: GenKind, key: string, who: string, data: Obj, need: string[], warn: string[] = []) => {
    const slot = slots[kind];
    if (!slot || !(SLOTS as readonly string[]).includes(slot)) return;
    if (kind === "hero" && lg.light) data = { ...data, logo: lg.light };
    if ((kind === "cpu" || kind === "gpu") && lg.dark) data = { ...data, logoDark: lg.dark };
    const stem = `${kind}_${safe(key)}`;
    if (!safe(key)) need.push("名前に使うコード（SKU・SKU コード）が空");
    const name = `${stem}_${hash(`${GEN_VER[kind]}§${JSON.stringify(data)}`).padStart(4, "0").slice(-4)}.jpg`;
    const ok = need.length === 0;
    items.push({ kind, slot, stem, name, who, data, need, warn, ok });
    if (ok) files[slot] = name;
  };
  const row = (r: Obj, need: string[], strict: boolean): string | null => {
    const o = tplLine(str(r.v), v.resolve, v.known);
    const lab = `「${str(r.k) || "?"}」`;
    if (o.unknown.length) {
      need.push(`${lab}で使えない項目：${o.unknown.map((k) => `{${k}}`).join(" ")}`);
      return null;
    }
    if (!o.text) {
      if (strict) need.push(`${lab}の値が空`);
      return null;
    }
    if (o.empty.length) {
      need.push(`${lab}で値が入らない項目：${o.empty.map((k) => `{${k}}`).join(" ")}`);
      return null;
    }
    return o.text;
  };
  const caseImg = obj(pCase?.image);
  const casePhoto = str(caseImg.photo);
  if (slots.main) {
    const need: string[] = [];
    if (!pCase) need.push("ケースの部品が決まっていない");
    else photoNeed(casePhoto, "ケースの写真", need);
    add("main", pcode(pCase), pCase?.name ?? "", { product: casePhoto, size: Math.max(800, Math.min(1600, num(caseImg.size) || 1430)) }, need);
  }
  if (slots.hero) {
    const need: string[] = [];
    const rows: string[][] = [];
    if (!pCase) need.push("ケースの部品が決まっていない");
    else photoNeed(casePhoto, "ケースの写真", need);
    const heroRows = (g.heroRows as Obj[] | undefined) ?? [];
    for (const r0 of heroRows) {
      const r = obj(r0);
      if (!str(r.k).trim() && !str(r.v).trim()) continue;
      const t = row(r, need, true);
      if (t != null) rows.push([str(r.k), t]);
    }
    if (!heroRows.length) need.push("表の行がない");
    add(
      "hero",
      v.sku,
      v.sku,
      { series: str(g.seriesText).trim() || v.seriesName, lines: lines(g.heroLines), product: casePhoto, rows, scale: Math.max(80, Math.min(140, num(g.heroScale) || 120)), cut: g.heroCut !== false },
      need,
      lines(g.heroLines).length ? [] : ["見出しが空"],
    );
  }
  if (slots.cpu) {
    const pg = obj(pCpu?.image);
    const au = autoCpuText(pCpu?.name ?? "");
    const need: string[] = [];
    const warn: string[] = [];
    if (!pCpu) need.push("CPU の部品が決まっていない");
    else photoNeed(str(pg.photo), "CPU の写真", need);
    const specs = sh.cpuSpecs.map((k, i) => [k.trim(), str(((pg.specs as unknown[] | undefined) ?? [])[i]).trim()]).filter((x) => x[0] && x[1]);
    const data: Obj = {
      model: str(pg.model).trim() || au.model,
      num: lines(pg.num).length ? lines(pg.num) : lines(au.num),
      h: lines(pg.h),
      body: str(pg.body).trim(),
      specs,
      note: str(pg.note).trim(),
      photo: str(pg.photo),
    };
    if (pg.photo === "builtin:cpu") data.crop = {};
    else data.pos = { x: num(pg.px) ?? 50, y: num(pg.py) ?? 50, z: Math.max(1, (num(pg.pz) || 100) / 100) };
    if (pCpu) {
      if (!(data.h as string[]).length) warn.push("見出しが空");
      if (!specs.length) warn.push("仕様の表が空");
    }
    add("cpu", pcode(pCpu), pCpu?.name ?? "", data, need, warn);
  }
  if (slots.gpu) {
    const pg = obj(pGpu?.image);
    const au = autoGpuText(pGpu?.name ?? "");
    const need: string[] = [];
    const warn: string[] = [];
    const fps = (pg.fps as unknown[] | undefined) ?? [];
    const defined = sh.games.map((gm, i) => ({ game: str(gm.game).trim(), cond: str(gm.cond).trim(), fps: num(fps[i]) })).filter((x) => x.game);
    const games = defined.filter((x) => (x.fps ?? 0) > 0);
    const notes = lines(sh.gpuNotes);
    if (!pGpu) need.push("グラボの部品が決まっていない");
    else if (!defined.length) need.push("測定するゲームの名前");
    else if (!games.length) need.push("fps の実測値");
    const photo = str(pg.photo) || "builtin:gpu";
    if (pGpu && photo !== "builtin:gpu" && !v.hasPhoto(photo)) need.push("グラボの写真（台帳の写真は移せないので、素材に上げて選び直す）");
    if (pGpu && games.length && games.length < defined.length) warn.push("fps が未入力のゲームがある（そのゲームは載りません）");
    if (pGpu && !notes.length) warn.push("測定条件の注記が空");
    add("gpu", pcode(pGpu), pGpu?.name ?? "", { brand: str(pg.brand).trim() || au.brand, name: str(pg.name).trim() || au.name, suffix: pg.suffix == null ? "搭載" : str(pg.suffix), games, notes, photo }, need, warn);
  }
  if (slots.spec) {
    const need: string[] = [];
    const rows: string[][] = [];
    const model = tplLine(g.model == null || g.model === "" ? "{sku}" : str(g.model), v.resolve, v.known);
    if (!model.text || model.empty.length || model.unknown.length) need.push("型番が空（SKU が未設定）");
    for (const r0 of (g.specRows as Obj[] | undefined) ?? []) {
      const r = obj(r0);
      if (!str(r.k).trim()) continue;
      const t = row(r, need, false);
      if (t != null) rows.push(r.sub ? [str(r.k), t, str(r.sub)] : [str(r.k), t]);
    }
    if (!rows.length) need.push("表の行がない");
    add("spec", v.sku, v.sku, { model: model.text, title: str(g.specTitle).trim() || "製品詳細スペック", rows, notes: lines(g.specNotes) }, need);
  }
  return { items, files };
}

/** シリーズ全体の画像（同じ内容は1枚）と、足りない入力の一覧 */
export function genPlan(views: { sku: string; gen: ReturnType<typeof genView> }[]) {
  const uniq = new Map<string, GenItem & { skus: string[] }>();
  const lacks = new Map<string, { kind: GenKind; need: string; whos: string[]; count: number }>();
  let total = 0;
  let configs = 0;
  for (const v of views) {
    if (!v.gen) continue;
    configs += 1;
    for (const it of v.gen.items) {
      total += 1;
      if (it.ok) {
        const u = uniq.get(it.name) ?? { ...it, skus: [] };
        u.skus.push(v.sku);
        uniq.set(it.name, u);
      } else
        for (const nd of it.need) {
          const key = `${it.kind}|${nd}`;
          const l = lacks.get(key) ?? { kind: it.kind, need: nd, whos: [], count: 0 };
          l.count += 1;
          if (it.who && !l.whos.includes(it.who)) l.whos.push(it.who);
          lacks.set(key, l);
        }
    }
  }
  return { items: [...uniq.values()], lacks: [...lacks.values()], total, configs };
}

/** 構成の画像の割り当て（台帳の imagesFor）：パーツで決まる位置 → 組ごと → 共通。作る画像は、その位置で手の割り当てより強い */
export function imagesFor(images: Obj, axisKeys: string[], sel: Record<string, string>, gen: ReturnType<typeof genView>): Record<string, string> {
  const by = ((images.by as string[] | undefined) ?? []).filter((k) => axisKeys.includes(k));
  const set = obj(obj(images.sets)[by.map((id) => sel[id] ?? "").join("|")]);
  const common = obj(images.common);
  const per = obj(images.per);
  const out: Record<string, string> = {};
  for (const s of SLOTS) {
    const r = obj(per[s]);
    const rule = r.axis && axisKeys.includes(str(r.axis)) ? r : null;
    const f = rule ? obj(rule.map)[sel[str(rule.axis)] ?? ""] : set[s] || common[s];
    if (f) out[s] = str(f);
  }
  if (gen)
    for (const it of gen.items) {
      if (it.ok) out[it.slot] = it.name;
      else delete out[it.slot];
    }
  return out;
}

/** シリーズの画像の設定の初期値（台帳の genDefaults）。表の行は項目と固定の部品の枠から作る */
export function genDefaults(entries: { key: string; categoryName: string; partCategory: string }[], warranty: string): Obj {
  const pick = (test: (x: (typeof entries)[number]) => boolean, lab: string) => {
    const x = entries.find(test);
    return x ? { k: lab, v: `{${x.key}}` } : null;
  };
  const heroRows = [
    pick((x) => x.partCategory === "cpu", "CPU"),
    pick((x) => x.partCategory === "memory", "メモリ"),
    pick((x) => x.partCategory === "gpu", "GPU"),
    pick((x) => x.partCategory === "ssd", "SSD"),
  ].filter(Boolean);
  const order = ["os", "cpu", "cooler", "gpu", "motherboard", "memory", "ssd", "psu", "case", "fan"];
  const cats = [...new Set(entries.map((x) => x.categoryName))];
  const pcOf = (n: string) => entries.find((x) => x.categoryName === n)?.partCategory ?? "other";
  cats.sort((p, q) => {
    const i = order.indexOf(pcOf(p));
    const j = order.indexOf(pcOf(q));
    return (i < 0 ? 99 : i) - (j < 0 ? 99 : j);
  });
  const specRows: Obj[] = cats.map((cn) => {
    const xs = entries.filter((x) => x.categoryName === cn);
    return { k: pcOf(cn) === "gpu" ? "GPU" : cn, v: xs.map((x, i) => (i === 0 ? `{${x.key}.説明}` : `[ / {${x.key}.説明}]`)).join(""), sub: "" };
  });
  specRows.push({ k: "保証", v: /^\d+\s*(年|か月|ヶ月|カ月|ケ月)$/.test(warranty.trim()) ? "出荷日より{保証}間" : "{保証}", sub: "" });
  specRows.push({ k: "サポート体制", v: "メール・Amazonメッセージで対応", sub: "24時間受付　※返信は営業時間内となります。" });
  return {
    on: true,
    slots: { ...GEN_SLOTS0 },
    seriesText: "",
    heroLines: "本物を、\nもっと手ごろに。",
    heroRows,
    model: "{sku}",
    specTitle: "製品詳細スペック",
    specRows,
    specNotes: "※部材調達の都合により、記載のパーツと同等以上の製品に変更される場合があります。",
  };
}
