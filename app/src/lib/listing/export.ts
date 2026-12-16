import "server-only";
import { createHash } from "node:crypto";
import JSZip from "jszip";
import { query, withActor } from "@/lib/db";
import { existingProducts, publicImageUrl } from "@/lib/listing/files";
import { hash, SLOTS } from "@/lib/listing/imagegen-calc";
import { getSeriesImages } from "@/lib/listing/images";
import { getSeriesPricing } from "@/lib/listing/pricing";
import { computeSeries } from "@/lib/listing/texts";
import type { DescView } from "@/lib/listing/tpl-calc";
import { autoRules, colName, defaultOn, guessStrings, NA_RE, OFFER_RE, PRESETS, readTemplate, themeCols, unitField, validFor, verifyOutput, writeTemplate, ACT_RE, listNorm } from "@/lib/listing/xlsx-core";
import { loadFile, saveFile } from "@/lib/storage";

// 出品台帳の在庫ファイルの書き出し（仕様書 F15 ⑤）。台帳の buildExport・planExport・runExport を、基幹システムのデータに合わせて移したもの。
//   ・書き出したファイルは人がセラーセントラルでアップロードする（SP-API で出品・価格を送らない。ルール4・6）
//   ・止める条件（要修正の構成・必須の列・売価の確認など）は台帳と同じ。売価の行があるときは、人が売価を目で確かめてから書き出す
//   ・書き出したら、前回の要約（last）・登録済み・SKU の固定を記録する

export type Preset = "new" | "price" | "regroup" | "title" | "desc" | "image" | "all";
export const PRESET_LIST = PRESETS as Record<Preset, { label: string; hint: string; who: "new" | "live" | "all"; kinds: string[] | null; parent: "ifnew" | "no" | "yes" }>;
const SIG_KINDS = ["price", "title", "variation", "image", "desc"] as const;
const PRICE_CODES = ["noprice", "badprice", "loss", "jump", "cost"];

type Col = { c: number; field: string; label: string; group: string; req?: string };
type Rule = { key?: string; id?: string; field: string; tpl: string; kind: string; scope: string };
type TemplateInfo = { columns: Col[]; dataRow: number; sheetName: string; settings: Record<string, string>; lists?: Record<string, string[]>; strict?: Record<string, boolean>; defaults?: Record<string, string> | null; fp: string; fileName: string; existingCount?: number; filled?: number; isMacro?: boolean };

// ---------- テンプレート ----------

export async function getTemplate(): Promise<{ id: number; fileName: string; uploadedAt: Date; info: TemplateInfo; storageUri: string } | null> {
  const [r] = await query<{ id: number; file_name: string; uploaded_at: Date; info: TemplateInfo; storage_uri: string }>(
    `SELECT t.id::int AS id, t.file_name, t.uploaded_at, t.info, t.storage_uri FROM core.listing_settings s JOIN core.listing_templates t ON t.id = s.template_id WHERE s.id = 1`,
  );
  return r ? { id: r.id, fileName: r.file_name, uploadedAt: r.uploaded_at, info: r.info, storageUri: r.storage_uri } : null;
}

/** 台帳での項目名（CPU・グラボ・メモリ・SSD・OS）。列のルールの差し込みに使う */
async function kindNames(): Promise<Record<string, string>> {
  const rows = await query<{ name: string; part_category: string }>(
    `SELECT a.name, k.part_category FROM core.listing_axes a JOIN core.listing_categories k ON k.key = a.category_key ORDER BY a.series_id, a.sort_order`,
  );
  const cats = await query<{ name: string; part_category: string; slots: number }>(`SELECT name, part_category, slots FROM core.listing_categories ORDER BY sort_order`);
  const map: Record<string, string> = { cpu: "cpu", gpu: "gpu", memory: "ram", ssd: "ssd", case: "case", os: "os" };
  const out: Record<string, string> = {};
  for (const r of rows) {
    const k = map[r.part_category];
    if (k && !out[k]) out[k] = r.name;
  }
  for (const c of cats) {
    const k = map[c.part_category];
    if (k && !out[k]) out[k] = c.slots > 1 ? `${c.name}1` : c.name;
  }
  return out;
}

const guessAxisCol = (columns: Col[], partCategory: string) => {
  const re: Record<string, RegExp> = {
    case: /^color(_name)?\b/,
    gpu: /^graphics_coprocessor\b|^graphics_description\b/,
    ssd: /^(hard_disk|solid_state_storage|flash_memory)\b.*size.*value$|^hard_disk_size$/,
    cpu: /^cpu_model\b.*(model_name|value)$|^processor_description\b/,
    memory: /^(computer_memory|ram_memory)\b.*size.*value$|^computer_memory_size$/,
  };
  const c = re[partCategory] && columns.find((x) => re[partCategory].test(x.field));
  return c ? c.field : "";
};

/** テンプレート（Excel）を読み込む。列のルール・出品アクションの値・商品タイプを、台帳と同じように用意する */
export async function uploadTemplate(userId: number, fileName: string, bytes: Uint8Array): Promise<{ ok: boolean; message: string }> {
  let info: TemplateInfo & { existing: unknown[] };
  try {
    info = await readTemplate(JSZip, bytes, fileName);
  } catch (e) {
    return { ok: false, message: (e as Error)?.message || "テンプレートを読み込めませんでした。" };
  }
  const sha = createHash("sha256").update(bytes).digest("hex");
  const uri = await saveFile(bytes, sha, "xlsx");
  const { existing, ...rest } = info;
  const stored = { ...rest, existingCount: existing.length };
  const col = (re: RegExp) => info.columns.find((c) => re.test(c.field));
  const opts = {
    ptype: validFor(info, col(/^(product_type|feed_product_type)\b/)) as string[],
    action: validFor(info, col(ACT_RE)) as string[],
    parentage: validFor(info, col(/^parentage_level\b|^parent_child$/)) as string[],
    rel: validFor(info, col(/child_relationship_type$|^relationship_type$/)) as string[],
  };
  let ptypeOwn = "";
  if (info.settings?.ptds) {
    try {
      const own = Buffer.from(info.settings.ptds, "base64").toString("latin1").split(/[,;|\s]+/).filter((x) => /^[A-Z0-9_]+$/.test(x));
      if (own.length === 1) ptypeOwn = own[0];
    } catch {
      // 読めなければ使わない
    }
  }
  const [s] = await query<{ strings: Record<string, string>; column_rules: Rule[] }>(`SELECT strings, column_rules FROM core.listing_settings WHERE id = 1`);
  const strings = { ...s.strings };
  for (const [k, list] of [["create", opts.action], ["update", opts.action], ["del", opts.action], ["parent", opts.parentage], ["child", opts.parentage], ["rel", opts.rel]] as const)
    if (strings[k] && list.length && !list.includes(strings[k])) strings[k] = "";
  const guessed = guessStrings(info, strings);
  const series = await query<{ id: number; product_type: string; variation_theme: string; warranty: string }>(`SELECT id::int AS id, product_type, variation_theme, warranty FROM core.listing_series`);
  const pc = /COMPUTER/i.test(ptypeOwn || opts.ptype.join(" "));
  const added = autoRules(info.columns, s.column_rules, { lists: info.lists, names: await kindNames(), pc, warranty: series.length > 0 && series.every((x) => x.warranty.trim()) }) as Rule[];
  const rules = [...s.column_rules, ...added.map((r) => ({ key: r.id, field: r.field, tpl: r.tpl, kind: r.kind, scope: r.scope }))];
  const fields = new Set(info.columns.map((c) => c.field));
  await withActor({ kind: "user", userId }, async (c) => {
    const {
      rows: [t],
    } = await c.query<{ id: number }>(
      `INSERT INTO core.listing_templates (file_name, storage_uri, sha256, fp, info, uploaded_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id::int AS id`,
      [fileName.slice(0, 200), uri, sha, info.fp, JSON.stringify(stored), userId],
    );
    await c.query(`UPDATE core.listing_settings SET template_id = $1, strings = $2, column_rules = $3 WHERE id = 1`, [t.id, JSON.stringify(guessed), JSON.stringify(rules)]);
    const ptype = ptypeOwn || (opts.ptype.length === 1 ? opts.ptype[0] : "");
    if (ptype) await c.query(`UPDATE core.listing_series SET product_type = $1 WHERE product_type = ''`, [ptype]);
    // テンプレートにない列を指しているバリエーション項目は外し、テーマのないシリーズは列を推し量る
    const axes = await c.query<{ id: number; column_field: string; theme: string; part_category: string }>(
      `SELECT a.id::int AS id, a.column_field, s.variation_theme AS theme, k.part_category FROM core.listing_axes a
         JOIN core.listing_series s ON s.id = a.series_id JOIN core.listing_categories k ON k.key = a.category_key`,
    );
    for (const a of axes.rows) {
      let f = a.column_field && fields.has(a.column_field) ? a.column_field : "";
      if (!f && !a.theme) f = guessAxisCol(info.columns, a.part_category);
      if (f !== a.column_field) await c.query(`UPDATE core.listing_axes SET column_field = $2 WHERE id = $1`, [a.id, f]);
    }
  });
  return { ok: true, message: `テンプレートを読み込みました（${info.columns.length} 列${added.length ? `。列のルールを ${added.length} 件足しました` : ""}）。` };
}

// ---------- 書き出す行 ----------

type ChildView = {
  childId: number;
  sku: string;
  title: string;
  price: number | null;
  live: boolean;
  enabled: boolean;
  asin: string | null;
  last: Record<string, unknown> | null;
  amazonPrice: number | null;
  issues: { level: "error" | "warn"; code: string; message: string }[];
  desc: DescView;
  descSig: string;
  axisParts: { key: string; name: string; column: string; colTpl: string; unitTpl: string; varVal: string }[];
  resolve: (key: string) => string | null;
  imgs: Record<string, string>;
  label: string;
};
type SeriesView = {
  id: number;
  name: string;
  parentSku: string;
  parentLive: boolean;
  productType: string;
  variationTheme: string;
  parentTitle: string;
  dropParentSkus: string;
  defaultQty: number | null;
  issues: string[];
  views: ChildView[];
  parentResolve: (key: string) => string | null;
};

async function seriesViews(seriesIds?: number[]): Promise<SeriesView[]> {
  const series = await query<{ id: number; name: string; parent_live: boolean; product_type: string; variation_theme: string; drop_parent_skus: string; default_qty: number | null }>(
    `SELECT id::int AS id, name, parent_live, product_type, variation_theme, drop_parent_skus, default_qty FROM core.listing_series ORDER BY sort_order, id`,
  );
  const out: SeriesView[] = [];
  for (const s of series) {
    if (seriesIds && !seriesIds.includes(s.id)) continue;
    const [r, pricing, images, axes, kids] = await Promise.all([
      computeSeries(s.id),
      getSeriesPricing(s.id),
      getSeriesImages(s.id),
      query<{ key: string; name: string; column_field: string; col_tpl: string; unit_tpl: string }>(
        `SELECT key, name, column_field, col_tpl, unit_tpl FROM core.listing_axes WHERE series_id = $1 ORDER BY sort_order, id`,
        [s.id],
      ),
      query<{ id: number; asin: string | null; last: Record<string, unknown> | null; amazon_price: string | null }>(
        `SELECT id::int AS id, asin, last, amazon_price FROM core.listing_children WHERE series_id = $1`,
        [s.id],
      ),
    ]);
    if (!r || !pricing || !images) continue;
    const price = new Map(pricing.children.map((c) => [c.id, c]));
    const img = new Map(images.children.map((c) => [c.id, c.slots]));
    const kid = new Map(kids.map((k) => [k.id, k]));
    const views: ChildView[] = r.texts.children.map((c) => {
      const x = r.ctx.get(c.id)!;
      const p = price.get(c.id)!;
      const slots = img.get(c.id) ?? {};
      const axisParts = axes.map((a) => {
        const v = x.resolve(`${a.name}.amazon`) ?? "";
        return { key: a.key, name: a.name, column: a.column_field, colTpl: a.col_tpl, unitTpl: a.unit_tpl, varVal: v };
      });
      const k = kid.get(c.id)!;
      return {
        childId: c.id,
        sku: c.sku,
        title: c.title,
        price: p.price,
        live: c.live,
        enabled: c.enabled,
        asin: k.asin,
        last: k.last,
        amazonPrice: k.amazon_price === null ? null : Number(k.amazon_price),
        issues: [...p.issues.map((i) => ({ level: i.level, code: i.code, message: i.message })), ...c.issues.filter((i) => !i.code.match(/^(feat|token|blen|hlen|dlen|btotal|sym|emoji|sep|bfew)$/))],
        desc: c.desc,
        descSig: c.desc.empty ? "" : hash(`${c.desc.bullets.join("\u0001")}\u0002${c.desc.highlight}\u0002${c.desc.body}`),
        axisParts,
        resolve: x.resolve,
        imgs: Object.fromEntries(Object.entries(slots).filter(([, v]) => v).map(([sl, v]) => [sl, v!.name])),
        label: axisParts.map((a) => a.varVal).join(" / "),
      };
    });
    out.push({
      id: s.id,
      name: s.name,
      parentSku: r.texts.parent.sku,
      parentLive: s.parent_live,
      productType: s.product_type,
      variationTheme: s.variation_theme,
      parentTitle: r.texts.parent.title,
      dropParentSkus: s.drop_parent_skus,
      defaultQty: s.default_qty,
      issues: r.texts.seriesIssues.filter((m) => /親 SKU/.test(m)),
      views,
      parentResolve: r.parentResolve,
    });
  }
  return out;
}

const sigOf = (s: SeriesView, v: ChildView) => ({
  price: v.price,
  title: hash(v.title),
  variation: hash([s.parentSku, s.variationTheme, v.axisParts.map((a) => `${a.key}=${a.varVal}`).sort().join("|")].join("§")),
  image: hash(SLOTS.map((sl) => v.imgs[sl] || "").join("|")),
  desc: v.descSig,
});
function changedKinds(s: SeriesView, v: ChildView): string[] {
  const now = sigOf(s, v) as Record<string, unknown>;
  const last = v.last;
  return SIG_KINDS.filter((k) => (k === "desc" ? (now.desc || "") !== ((last && last.desc) || "") : !last || now[k] !== last[k]));
}

type Cells = Map<string, string | number> & { off?: { field: string; value: string }[] };
export type ExportRow = { kind: "drop" | "parent" | "child"; seriesId: number; childId?: number; sku: string; action: "create" | "update" | "del"; cells: Cells; price?: number | null; prev?: number | null; label: string; view?: ChildView };

const render = (tpl: string, resolve: (k: string) => string | null) =>
  String(tpl ?? "")
    .replace(/\{([^{}]+)\}/g, (_m, key: string) => resolve(key.trim()) ?? "")
    .replace(/[ 　]{2,}/g, " ")
    .trim();

export type ExportOpts = { preset: Preset; seriesIds?: number[]; changedOnly?: boolean; deletes?: boolean };

async function buildExport(opts: ExportOpts, tpl: TemplateInfo, rules: Rule[], strings: Record<string, string>, defaultModes: Record<string, string>, imageBase: string) {
  const preset = PRESET_LIST[opts.preset] ?? PRESET_LIST.new;
  const series = await seriesViews(opts.seriesIds);
  const tcols = tpl.columns;
  const tset = new Set(tcols.map((c) => c.field));
  const defaults = tpl.defaults ?? null;
  const ruled = new Set(rules.map((r) => r.field));
  const lists = tpl.lists ?? {};
  const strict = tpl.strict ?? {};
  // 画像の URL：基幹システムにある商品画像なら公開の URL、なければ台帳の置き場所の URL（設定があれば）
  const allImgs = [...new Set(series.flatMap((s) => s.views.flatMap((v) => Object.values(v.imgs))))];
  const have = await existingProducts(allImgs);
  const imgUrl = (f?: string) => {
    if (!f) return "";
    if (/^https?:\/\//i.test(f)) return f;
    if (have.has(f)) return publicImageUrl(f);
    const b = imageBase.trim();
    return b ? `${b.replace(/\/+$/, "")}/${f.split("/").map(encodeURIComponent).join("/")}` : "";
  };
  const cellsFor = (s: SeriesView, v: ChildView | null, extra: Record<string, string | number | null>, isParent: boolean, kinds: string[] | null, isLive: boolean): Cells => {
    const cells: Cells = new Map();
    const resolve = (key: string) => {
      if (Object.prototype.hasOwnProperty.call(extra, key)) {
        const x = extra[key];
        return x == null ? null : String(x);
      }
      return v ? v.resolve(key) : s.parentResolve(key);
    };
    if (!kinds && defaults) {
      const mine = new Set(ruled);
      if (v) for (const a of v.axisParts) if (a.column) mine.add(a.column);
      for (const f of [...mine]) {
        const u = unitField(tcols, f);
        if (u) mine.add(u);
      }
      for (const t of themeCols(tcols, s.variationTheme)) {
        if (t.field) mine.add(t.field);
        if (t.unit) mine.add(t.unit);
      }
      for (const f of Object.keys(defaults)) {
        if (!tset.has(f) || mine.has(f) || !defaultOn({ defMode: defaultModes }, f) || (isParent && OFFER_RE.test(f))) continue;
        cells.set(f, defaults[f]);
      }
    }
    const put = (field: string, t: string, kind: string) => {
      if (kind !== "core" && kinds && !kinds.includes(kind)) return;
      if (kind === "offer" && isLive) return; // 登録済み SKU の在庫数は上書きしない
      if (kind === "price") {
        if (!isParent && extra.price != null && /^\{price\}$/.test(String(t).trim())) cells.set(field, Number(extra.price));
        return;
      }
      const text = render(t, resolve);
      if (text !== "") cells.set(field, kind === "offer" && /^\d+$/.test(text) ? Number(text) : text);
    };
    for (const r of rules) {
      if (!r.field || (r.scope === "child" && isParent) || (r.scope === "parent" && !isParent)) continue;
      put(r.field, r.tpl, r.kind || "attr");
    }
    if (!isParent && v)
      for (const a of v.axisParts) {
        if (!a.column) continue;
        const u = unitField(tcols, a.column);
        put(a.column, a.colTpl || `{${a.name}${u ? ".容量" : ".amazon"}}`, "variation");
        if (u && !ruled.has(u) && cells.has(a.column)) put(u, a.unitTpl || `{${a.name}.容量単位}`, "variation");
      }
    const off: { field: string; value: string }[] = [];
    for (const [f, val] of cells) {
      const L = lists[f];
      if (!L || !L.length || typeof val !== "string" || L.includes(val)) continue;
      const k = listNorm(val);
      const hit = L.find((x) => listNorm(x) === k);
      if (hit) cells.set(f, hit);
      else if (strict[f]) off.push({ field: f, value: val });
    }
    if (off.length) cells.off = off;
    return cells;
  };
  const coreOnly = (cells: Cells) => [...cells.keys()].every((f) => rules.find((x) => x.field === f)?.kind === "core");
  const rows: ExportRow[] = [];
  for (const s of series) {
    const base = { productType: s.productType, variationTheme: s.variationTheme, relType: strings.rel || "", qty: s.defaultQty == null ? "" : String(s.defaultQty) };
    if (opts.preset === "regroup")
      for (const old of s.dropParentSkus.split(/[\s,、]+/).filter(Boolean)) {
        const cells: Cells = new Map();
        const ex = { ...base, sku: old, action: strings.del || "", parentage: "", parentSku: "", title: "" };
        for (const r of rules) if (r.kind === "core") {
          const t = render(r.tpl, (k) => (k in ex ? String((ex as Record<string, string>)[k]) : null));
          if (t !== "") cells.set(r.field, t);
        }
        rows.push({ kind: "drop", seriesId: s.id, sku: old, action: "del", cells, label: "旧親を削除" });
      }
    const picked: { v: ChildView; del?: boolean }[] = [];
    for (const v of s.views) {
      if (!v.enabled) {
        if (opts.deletes && v.live) picked.push({ v, del: true });
        continue;
      }
      if (preset.who === "new" && v.live) continue;
      if (preset.who === "live" && !v.live) continue;
      if (opts.changedOnly && v.live) {
        const ck = changedKinds(s, v);
        const want = preset.kinds ?? [...SIG_KINDS];
        if (!want.some((k) => ck.includes(k))) continue;
      }
      picked.push({ v });
    }
    const wantParent = preset.parent === "yes" || (preset.parent === "ifnew" && !s.parentLive);
    if (wantParent && (picked.some((p) => !p.del) || preset.parent === "yes")) {
      const first = s.views.find((v) => v.enabled) ?? null;
      const extra: Record<string, string | number | null> = { ...base, sku: s.parentSku, action: s.parentLive ? strings.update || "" : strings.create || "", parentage: strings.parent || "", parentSku: "", title: s.parentTitle };
      if (first) {
        extra["img.MAIN"] = imgUrl(first.imgs.MAIN);
        first.desc.bullets.forEach((b, i) => (extra[`bullet.${i + 1}`] = b));
        extra.highlight = first.desc.highlight;
        extra.description = first.desc.body;
      }
      const cells = cellsFor(s, null, extra, true, s.parentLive ? preset.kinds : null, s.parentLive);
      if (!coreOnly(cells)) rows.push({ kind: "parent", seriesId: s.id, sku: s.parentSku, action: s.parentLive ? "update" : "create", cells, label: `${s.name}（親）` });
    }
    for (const p of picked) {
      const v = p.v;
      const extra: Record<string, string | number | null> = { ...base, sku: v.sku, title: v.title, price: v.price, parentage: strings.child || "", parentSku: s.parentSku, action: p.del ? strings.del || "" : v.live ? strings.update || "" : strings.create || "" };
      for (const sl of SLOTS) extra[`img.${sl}`] = imgUrl(v.imgs[sl]);
      v.desc.bullets.forEach((b, i) => (extra[`bullet.${i + 1}`] = b));
      extra.highlight = v.desc.highlight;
      extra.description = v.desc.body;
      let cells: Cells;
      if (p.del) {
        cells = new Map();
        for (const r of rules) if (r.kind === "core") {
          const t = render(r.tpl, (k) => (k in extra ? String(extra[k] ?? "") : null));
          if (t !== "") cells.set(r.field, t);
        }
      } else {
        cells = cellsFor(s, v, extra, false, v.live ? preset.kinds : null, v.live);
        if (coreOnly(cells)) continue;
      }
      const prev = v.last && v.last.price != null ? Number(v.last.price) : v.amazonPrice;
      rows.push({ kind: "child", seriesId: s.id, childId: v.childId, sku: v.sku, action: p.del ? "del" : v.live ? "update" : "create", cells, price: p.del ? null : v.price, prev, view: v, label: v.label });
    }
  }
  return { rows, series };
}

export type ExportPlan = {
  rows: ExportRow[];
  blocks: string[];
  warns: string[];
  bad: { sku: string; label: string; seriesId: number; errs: string[] }[];
  priced: { sku: string; label: string; price: number; prev: number | null; margin: number | null }[];
  sig: string;
  priceField: string | null;
  priceOk: boolean;
  counts: { create: number; update: number; del: number; parent: number };
};

async function settingsRow() {
  const [s] = await query<{ strings: Record<string, string>; column_rules: Rule[]; default_modes: Record<string, string>; image_base_url: string; price_ok_fp: string | null }>(
    `SELECT strings, column_rules, default_modes, image_base_url, price_ok_fp FROM core.listing_settings WHERE id = 1`,
  );
  return s;
}

/** 書き出しの計画：行を組み立て、止めるべきことを洗い出す（台帳の planExport と同じ） */
export async function planExport(opts: ExportOpts): Promise<ExportPlan | null> {
  const t = await getTemplate();
  if (!t) return null;
  const st = await settingsRow();
  const tpl = t.info;
  const rules = st.column_rules;
  const strings = st.strings;
  const preset = PRESET_LIST[opts.preset] ?? PRESET_LIST.new;
  const { rows, series } = await buildExport(opts, tpl, rules, strings, st.default_modes, st.image_base_url);
  const colOf = new Map(tpl.columns.map((c) => [c.field, c]));
  const blocks: string[] = [];
  const warns: string[] = [];
  const ruleOf = (tok: string) => rules.find((r) => String(r.tpl).includes(tok) && colOf.has(r.field));
  const skuRule = rules.find((r) => String(r.tpl).trim() === "{sku}" && colOf.has(r.field));
  const priceRule = rules.find((r) => r.kind === "price" && colOf.has(r.field));
  if (!skuRule) blocks.push("SKU を書き込む列が決まっていません（列のルールに {sku} の行が必要です）");
  const gone = rules.filter((r) => r.field && !colOf.has(r.field));
  if (gone.length) warns.push(`今のテンプレートにない列のルールが ${gone.length} 件あります（その列は書き出されません）`);
  const acts = new Set(rows.map((r) => r.action));
  if (ruleOf("{action}")) {
    for (const [k, l] of [["create", "新規登録"], ["update", "部分更新"], ["del", "削除"]] as const) if (acts.has(k) && !strings[k]) blocks.push(`「${l}」のときに出品アクションの列へ書く値が決まっていません`);
  } else if (rows.length) warns.push("出品アクション（新規／更新）の列がルールにありません");
  const needVar = rows.some((r) => r.kind !== "drop" && r.action !== "del" && (r.action === "create" || !preset.kinds || preset.kinds.includes("variation")));
  if (needVar && ruleOf("{parentage}")) {
    if (rows.some((r) => r.kind === "parent") && !strings.parent) blocks.push("親の行に書く「親」の値が決まっていません");
    if (rows.some((r) => r.kind === "child") && !strings.child) blocks.push("子の行に書く「子」の値が決まっていません");
  }
  if (needVar && ruleOf("{relType}") && rows.some((r) => r.kind === "child" && r.action !== "del") && !strings.rel) blocks.push("親子関係のタイプに書く値が決まっていません");
  for (const s of series) {
    const rs = rows.filter((r) => r.seriesId === s.id);
    if (!rs.length) continue;
    const varOut = rs.some((r) => r.kind === "parent" || (r.kind === "child" && r.action !== "del" && (r.action === "create" || !preset.kinds || preset.kinds.includes("variation"))));
    if (ruleOf("{productType}") && !s.productType) blocks.push(`${s.name}：商品タイプが決まっていません`);
    if (!varOut) continue;
    s.issues.forEach((m) => blocks.push(`${s.name}：${m}`));
    if (ruleOf("{variationTheme}") && !s.variationTheme) blocks.push(`${s.name}：バリエーションテーマが決まっていません（台帳で決めてから取り込み直してください）`);
    const axes = s.views[0]?.axisParts ?? [];
    for (const a of axes) if (a.column && !colOf.has(a.column)) blocks.push(`${s.name}：バリエーション項目「${a.name}」の列が今のテンプレートにありません`);
    const tc = themeCols(tpl.columns, s.variationTheme) as { field: string; label: string; attr: string }[];
    if (tc.length > 0 && tc.every((x) => x.field)) {
      for (const x of tc) if (!axes.some((a) => a.column === x.field) && !rules.some((r) => r.field === x.field)) blocks.push(`${s.name}：テーマの項目「${x.label || x.attr}」に書くバリエーション項目が決まっていません`);
    }
    const kids = rs.filter((r) => r.kind === "child" && r.action !== "del" && (r.action === "create" || !preset.kinds || preset.kinds.includes("variation")));
    for (const a of axes) {
      if (!a.column || !colOf.has(a.column)) continue;
      const bad = kids.filter((r) => {
        const v = r.cells.get(a.column);
        return v != null && NA_RE.test(String(v));
      });
      if (bad.length) blocks.push(`${s.name}：${colName(colOf.get(a.column)!.c)}列「${colOf.get(a.column)!.label}」の値が「${bad[0].cells.get(a.column)}」の SKU が ${bad.length} 件あります（${bad[0].sku}）。Amazon は値なしとして扱い、親とつなげません`);
    }
    const vf = [...new Set(axes.filter((a) => a.column && colOf.has(a.column)).flatMap((a) => [a.column, unitField(tpl.columns, a.column)]).filter(Boolean))] as string[];
    if (vf.length && kids.length > 1) {
      const seen = new Map<string, string>();
      const dup: string[] = [];
      for (const r of kids) {
        const k = vf.map((f) => (r.cells.get(f) == null ? "" : String(r.cells.get(f)))).join("\u0001");
        if (seen.has(k)) dup.push(`${seen.get(k)} と ${r.sku}`);
        else seen.set(k, r.sku);
      }
      if (dup.length) blocks.push(`${s.name}：バリエーションの値がすべて同じになる SKU が ${dup.length} 組あります（例：${dup[0]}）`);
      for (const a of axes) {
        if (!a.column || !colOf.has(a.column)) continue;
        const n = kids.filter((r) => !r.cells.has(a.column)).length;
        if (n) blocks.push(`${s.name}：バリエーション項目「${a.name}」の列に書く値が空の SKU が ${n} 件あります`);
      }
    }
  }
  // 必須の列
  const reqCols = tpl.columns.filter((c) => c.req === "R");
  const missC = new Map<string, number>();
  const missP = new Map<string, number>();
  const offs = new Map<string, number>();
  for (const r of rows) {
    if (r.kind === "drop" || r.action === "del") continue;
    if (r.action === "create" || !preset.kinds)
      for (const c of reqCols) {
        const v = r.cells.get(c.field);
        if (v == null || v === "") {
          const m = r.kind === "parent" ? missP : missC;
          m.set(c.field, (m.get(c.field) ?? 0) + 1);
        }
      }
    for (const o of r.cells.off ?? []) offs.set(`${o.field}\u0001${o.value}`, (offs.get(`${o.field}\u0001${o.value}`) ?? 0) + 1);
  }
  const nm = (f: string) => `${colName(colOf.get(f)!.c)}列「${colOf.get(f)!.label || f}」`;
  if (missC.size) blocks.push(`必須の列が空の SKU があります：${[...missC].map(([f, n]) => `${nm(f)} ${n} 件`).join("、")}`);
  if (missP.size) warns.push(`親の行で必須の列が空です：${[...missP].map(([f]) => nm(f)).join("、")}（Amazon でエラーになることがあります）`);
  if (offs.size)
    warns.push(
      `選択肢から選ぶ列に、選択肢にない値があります：${[...offs]
        .slice(0, 6)
        .map(([k, n]) => {
          const [f, v] = k.split("\u0001");
          return `${nm(f)} に「${v}」（${n} 行）`;
        })
        .join("、")}`,
    );
  // 要修正の構成
  const bad: ExportPlan["bad"] = [];
  const descRules = rules.filter((r) => r.kind === "desc" && colOf.has(r.field));
  const descOut = (r: ExportRow) => !!r.view && !r.view.desc.empty && descRules.some((x) => x.scope !== "parent") && (r.action === "create" || !preset.kinds || preset.kinds.includes("desc"));
  let descWarn = 0;
  for (const r of rows) {
    if (r.kind !== "child" || r.action === "del" || !r.view) continue;
    const priced = !!priceRule && r.cells.has(priceRule.field);
    let errs = r.view.issues.filter((i) => i.level === "error" && (priced || r.action === "create" || !PRICE_CODES.includes(i.code))).map((i) => i.message);
    if (descOut(r)) {
      errs = errs.concat(r.view.desc.issues.filter((i) => i.level === "error").map((i) => `説明文：${i.message}`));
      if (r.view.desc.issues.some((i) => i.level === "warn")) descWarn += 1;
    }
    if (errs.length) bad.push({ sku: r.sku, label: r.label, seriesId: r.seriesId, errs });
  }
  if (descWarn) warns.push(`説明文に「注意」のある構成が ${descWarn} 件あります（記号・絵文字・合計文字数など）`);
  if (opts.preset === "desc" && !descRules.length) blocks.push("説明文を書き込む列が決まっていません（列のルールに種類「説明文」の行が必要です）");
  if (bad.length) blocks.push(`要修正の構成が ${bad.length} 件、書き出す行に入っています`);
  const pricedRows = priceRule ? rows.filter((r) => r.cells.has(priceRule.field)) : [];
  if (rows.some((r) => r.kind === "child" && r.action === "create") && !priceRule) blocks.push("売価を書き込む列が決まっていません（列のルールに種類「価格」の行が必要です）");
  const priceOk = st.price_ok_fp === tpl.fp;
  if (pricedRows.length && !priceOk) blocks.push("売価を書き込む列の確認がまだです（下の「列のルール」で確かめてください）");
  const imgRule = rules.find((r) => r.kind === "image" && colOf.has(r.field));
  if (imgRule) {
    const n = rows.filter((r) => r.kind === "child" && r.action !== "del" && r.view && Object.keys(r.view.imgs).length === 0 && (r.action === "create" || (preset.kinds ?? []).includes("image"))).length;
    if (n) warns.push(`画像がまだない構成が ${n} 件あります（画像の URL は空で書き出します。シリーズの「商品画像」で作れます）`);
  }
  const margin = new Map<number, number | null>();
  for (const s of series) {
    const p = await getSeriesPricing(s.id);
    for (const c of p?.children ?? []) margin.set(c.id, c.ev.margin);
  }
  const priced = pricedRows.map((r) => ({ sku: r.sku, label: r.label, price: Number(r.cells.get(priceRule!.field)), prev: r.prev ?? null, margin: r.childId ? (margin.get(r.childId) ?? null) : null }));
  return {
    rows,
    blocks,
    warns,
    bad,
    priced,
    sig: hash(priced.map((p) => `${p.sku}:${p.price}`).join(",")),
    priceField: priceRule?.field ?? null,
    priceOk,
    counts: {
      create: rows.filter((r) => r.action === "create").length,
      update: rows.filter((r) => r.action === "update").length,
      del: rows.filter((r) => r.action === "del").length,
      parent: rows.filter((r) => r.kind === "parent").length,
    },
  };
}

/** 書き出す：Excel を作り、読み直して照合し、置き場所に残して記録する。書き出した行の前回の要約・登録済みを付ける */
export async function runExport(userId: number, opts: ExportOpts & { markLive: boolean }, seenSig: string | null): Promise<{ ok: true; id: number; message: string } | { ok: false; message: string }> {
  const t = await getTemplate();
  if (!t) return { ok: false, message: "テンプレートを読み込んでください。" };
  const plan = await planExport(opts);
  if (!plan || plan.blocks.length) return { ok: false, message: "止めていることがあるので、書き出せません。" };
  if (!plan.rows.length) return { ok: false, message: "書き出す行がありません。" };
  if (plan.priced.length && seenSig !== plan.sig) return { ok: false, message: "売価を確かめてから書き出してください（売価が変わったら、確かめ直しです）。" };
  const preset = PRESET_LIST[opts.preset];
  const colOf = new Map(t.info.columns.map((c) => [c.field, c]));
  const st = await settingsRow();
  const skuRule = st.column_rules.find((r) => String(r.tpl).trim() === "{sku}" && colOf.has(r.field))!;
  const priceOf = (r: ExportRow) => (plan.priceField && r.cells.has(plan.priceField) ? Number(r.cells.get(plan.priceField)) : null);
  const mapRows = plan.rows.map((r) => {
    const m = new Map<number, string | number>();
    for (const [f, v] of r.cells) {
      const c = colOf.get(f);
      if (c) m.set(c.c, v);
    }
    return m;
  });
  const tplBytes = await loadFile(t.storageUri);
  const out: Uint8Array = await writeTemplate(JSZip, tplBytes, t.info, mapRows);
  const ver = await verifyOutput(JSZip, out, t.info, plan.rows.map((r) => ({ sku: r.sku, price: priceOf(r) })), colOf.get(skuRule.field)!.c, plan.priceField ? colOf.get(plan.priceField)!.c : null);
  if (!ver.ok) return { ok: false, message: `書き出したファイルの照合で不一致があったので、保存をやめました（${!ver.headerOk ? "見出しの行" : ver.mismatches.slice(0, 3).map((m: { sku: string; why: string }) => `${m.sku}：${m.why}`).join("／")}）。` };
  const now = new Date();
  const p2 = (n: number) => String(n).padStart(2, "0");
  const jst = new Date(now.getTime() + 9 * 3600_000);
  const name = `amazon_${opts.preset}_${jst.getUTCFullYear()}${p2(jst.getUTCMonth() + 1)}${p2(jst.getUTCDate())}-${p2(jst.getUTCHours())}${p2(jst.getUTCMinutes())}.xlsx`;
  const sha = createHash("sha256").update(out).digest("hex");
  const uri = await saveFile(out, sha, "xlsx");
  const id = await withActor({ kind: "user", userId }, async (c) => {
    const {
      rows: [e],
    } = await c.query<{ id: number }>(
      `INSERT INTO core.listing_exports (exported_by, template_id, preset, file_name, storage_uri, row_count, priced, rows) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id::int AS id`,
      [userId, t.id, opts.preset, name, uri, plan.rows.length, plan.priced.length, JSON.stringify(plan.rows.slice(0, 3000).map((r) => [r.sku, r.action, priceOf(r)]))],
    );
    const series = new Map<number, SeriesView>();
    for (const s of await seriesViews(opts.seriesIds)) series.set(s.id, s);
    for (const r of plan.rows) {
      const s = series.get(r.seriesId);
      if (!s) continue;
      if (r.kind === "drop") {
        const left = s.dropParentSkus.split(/[\s,、]+/).filter((x) => x && x !== r.sku).join(", ");
        await c.query(`UPDATE core.listing_series SET drop_parent_skus = $2 WHERE id = $1`, [s.id, left]);
        continue;
      }
      if (r.kind === "parent") {
        await c.query(`UPDATE core.listing_series SET parent_sku = $2, parent_sku_auto = false, parent_live = parent_live OR $3 WHERE id = $1`, [s.id, r.sku, r.action === "create" && opts.markLive]);
        continue;
      }
      if (!r.view) continue;
      if (r.action === "del") {
        await c.query(`UPDATE core.listing_children SET live = false, last = NULL WHERE id = $1`, [r.childId]);
        continue;
      }
      const sig = sigOf(s, r.view) as Record<string, unknown>;
      const descOut = !r.view.desc.empty;
      const kinds = (r.action === "create" || !preset.kinds ? [...SIG_KINDS] : preset.kinds).filter((k) => k !== "desc" || descOut);
      const last = { ...(r.view.last ?? {}) };
      for (const k of kinds) last[k] = sig[k];
      await c.query(
        `UPDATE core.listing_children SET last = $2, sku = $3, sku_auto = false, live = live OR $4, ack_jump = CASE WHEN $5 THEN NULL ELSE ack_jump END WHERE id = $1`,
        [r.childId, JSON.stringify(last), r.sku, r.action === "create" && opts.markLive, priceOf(r) !== null],
      );
    }
    return e.id;
  });
  return { ok: true, id, message: `${name} を作りました（${plan.rows.length} 行。照合 OK：SKU と売価 ${ver.priced} 件がこの画面の値と同じで、見出しの行も元のまま）。セラーセントラルでアップロードしてください。` };
}

/** Amazon で登録が通らなかったとき：この書き出しで「登録済み」にした SKU を未登録に戻す（ASIN のあるものは残す） */
export async function undoExport(userId: number, exportId: number): Promise<{ ok: boolean; message: string }> {
  const [e] = await query<{ rows: [string, string, number | null][]; undone_at: Date | null }>(`SELECT rows, undone_at FROM core.listing_exports WHERE id = $1`, [exportId]);
  if (!e) return { ok: false, message: "その書き出しはありません。" };
  if (e.undone_at) return { ok: false, message: "もう取り消してあります。" };
  const skus = e.rows.filter((r) => r[1] === "create").map((r) => r[0]);
  if (!skus.length) return { ok: false, message: "この書き出しに新規の行はありません。" };
  const r = await withActor({ kind: "user", userId }, async (c) => {
    const kids = await c.query(`UPDATE core.listing_children SET live = false, last = NULL WHERE sku = ANY($1::text[]) AND live AND asin IS NULL`, [skus]);
    const kept = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.listing_children WHERE sku = ANY($1::text[]) AND live AND asin IS NOT NULL`, [skus]);
    const par = await c.query(`UPDATE core.listing_series SET parent_live = false WHERE parent_sku = ANY($1::text[]) AND parent_live`, [skus]);
    await c.query(`UPDATE core.listing_exports SET undone_at = now() WHERE id = $1`, [exportId]);
    return { n: (kids.rowCount ?? 0) + (par.rowCount ?? 0), kept: kept.rows[0].n };
  });
  return { ok: true, message: `${r.n} 件を未登録に戻しました${r.kept ? `（ASIN のある ${r.kept} 件はそのまま）` : ""}。` };
}

export async function listExports() {
  return query<{ id: number; exported_at: Date; preset: Preset; file_name: string; row_count: number; priced: number; undone_at: Date | null; by: string; has_create: boolean }>(
    `SELECT e.id::int AS id, e.exported_at, e.preset, e.file_name, e.row_count, e.priced, e.undone_at, u.display_name AS by,
            EXISTS (SELECT 1 FROM jsonb_array_elements(e.rows) x WHERE x->>1 = 'create') AS has_create
       FROM core.listing_exports e JOIN core.users u ON u.id = e.exported_by ORDER BY e.id DESC LIMIT 30`,
  );
}

export async function exportFile(id: number): Promise<{ name: string; bytes: Buffer } | null> {
  const [e] = await query<{ file_name: string; storage_uri: string }>(`SELECT file_name, storage_uri FROM core.listing_exports WHERE id = $1`, [id]);
  return e ? { name: e.file_name, bytes: await loadFile(e.storage_uri) } : null;
}

/** 売価を書き込む列を確かめた（このテンプレートで） */
export async function confirmPriceColumn(userId: number): Promise<void> {
  const t = await getTemplate();
  if (!t) return;
  await withActor({ kind: "user", userId }, async (c) => {
    await c.query(`UPDATE core.listing_settings SET price_ok_fp = $1 WHERE id = 1`, [t.info.fp]);
  });
}

/** 列のルールを直す（書き込む値・対象。空の値は消す） */
export async function saveColumnRule(userId: number, field: string, tpl: string | null, scope: string, kind: string): Promise<{ ok: boolean; message: string }> {
  if (field.length > 300 || (tpl ?? "").length > 1000 || !["both", "child", "parent"].includes(scope) || !["core", "title", "price", "offer", "variation", "image", "desc", "attr"].includes(kind)) return { ok: false, message: "値が正しくありません。" };
  const st = await settingsRow();
  let rules = st.column_rules.filter((r) => r.field !== field);
  if (tpl !== null && tpl !== "") {
    const old = st.column_rules.find((r) => r.field === field);
    rules = [...rules, { key: old?.key ?? old?.id ?? `u${Date.now().toString(36)}`, field, tpl, kind, scope }];
  }
  await withActor({ kind: "user", userId }, async (c) => {
    await c.query(`UPDATE core.listing_settings SET column_rules = $1 WHERE id = 1`, [JSON.stringify(rules)]);
  });
  return { ok: true, message: tpl ? "列のルールを保存しました。" : "列のルールを消しました。" };
}
