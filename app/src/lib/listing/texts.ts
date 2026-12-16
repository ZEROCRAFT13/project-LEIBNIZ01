import "server-only";
import { query, withActor } from "@/lib/db";
import { resolveComposition, slotDefName, type CompCategory, type CompPart, type CompSeries } from "@/lib/listing/composition-calc";
import type { LedgerRule } from "@/lib/listing/ledger-import-calc";
import {
  autoParentSku,
  descView,
  makeResolver,
  renderTpl,
  seriesVar,
  skuFromTpl,
  titleSkuIssues,
  type DescTpl,
  type DescView,
  type Resolver,
  type TextIssue,
  type TplPart,
  type TplSeries,
} from "@/lib/listing/tpl-calc";

// 出品台帳のタイトル・SKU・説明文（画面：/listing/series/[id]/texts）。決め方は tpl-calc.ts。

export type ChildText = {
  id: number;
  enabled: boolean;
  live: boolean;
  storedSku: string;
  /** 型どおりの SKU（自動のとき）。手で決めた SKU・登録済みなら今の SKU */
  sku: string;
  skuAuto: boolean;
  title: string;
  desc: DescView;
  feat: string;
  label: string;
  issues: TextIssue[];
};

export type SeriesTexts = {
  id: number;
  name: string;
  templates: { titleTpl: string; parentTitleTpl: string; skuTpl: string; desc: DescTpl };
  parent: { storedSku: string; sku: string; auto: boolean; live: boolean; title: string };
  tokens: string[];
  seriesIssues: string[];
  children: ChildText[];
  titleLimit: number;
};

type PartRow = { id: number; key: string; name: string; category_key: string; title_text: string; amazon_text: string; code: string; desc_text: string; est_cost: string | null; attrs: Record<string, string>; image: Record<string, unknown> };

const tplPart = (p: PartRow): TplPart => ({
  name: p.name,
  title: p.title_text,
  amazon: p.amazon_text,
  code: p.code,
  desc: p.desc_text,
  cost: p.est_cost === null ? null : Number(p.est_cost),
  attrs: p.attrs ?? {},
});

/** 画像を作るときに使う、構成ごとの差し込みの値と部品 */
export type ChildCtx = {
  sku: string;
  title: string;
  resolve: Resolver;
  known: (key: string) => boolean;
  parts: { key: string; name: string; code: string; partCategory: string; image: Record<string, unknown> }[];
  /** バリエーション項目の key → 部品の key */
  sel: Record<string, string>;
};

export async function getSeriesTexts(seriesId: number): Promise<SeriesTexts | null> {
  return (await computeSeries(seriesId))?.texts ?? null;
}

export async function computeSeries(
  seriesId: number,
): Promise<{ texts: SeriesTexts; ctx: Map<number, ChildCtx>; parentResolve: Resolver; series: { images: Record<string, unknown>; imageGen: Record<string, unknown>; axisKeys: string[]; name: string; warranty: string }; imageShared: Record<string, unknown>; entries: { key: string; categoryName: string; partCategory: string }[] } | null> {
  const [s] = await query<{
    id: number;
    name: string;
    code: string;
    warranty: string;
    vars: { k: string; v: string }[];
    rules: LedgerRule[];
    title_tpl: string;
    parent_title_tpl: string;
    sku_tpl: string;
    descr: Partial<DescTpl>;
    images: Record<string, unknown>;
    image_gen: Record<string, unknown>;
    parent_sku: string;
    parent_sku_auto: boolean;
    parent_live: boolean;
  }>(
    `SELECT id::int AS id, name, code, warranty, vars, rules, title_tpl, parent_title_tpl, sku_tpl, descr, images, image_gen, parent_sku, parent_sku_auto, parent_live
       FROM core.listing_series WHERE id = $1`,
    [seriesId],
  );
  if (!s) return null;
  const [settings, cats, parts, axes, fixed, children, sel, allSkus] = await Promise.all([
    query<{ brand: string; title_limit: number; bullet_limit: number; highlight_limit: number; body_limit: number; body_break: "br" | "keep" | "space"; image_shared: Record<string, unknown> }>(
      `SELECT brand, title_limit, bullet_limit, highlight_limit, body_limit, body_break, image_shared FROM core.listing_settings WHERE id = 1`,
    ),
    query<{ key: string; name: string; part_category: string; max_qty: number; slots: number; sum_qty: boolean }>(
      `SELECT key, name, part_category, max_qty, slots, sum_qty FROM core.listing_categories ORDER BY sort_order, key`,
    ),
    query<PartRow>(`SELECT id::int AS id, key, name, category_key, title_text, amazon_text, code, desc_text, est_cost, attrs, image FROM core.listing_parts`),
    query<{ id: number; key: string; name: string; category_key: string }>(
      `SELECT id::int AS id, key, name, category_key FROM core.listing_axes WHERE series_id = $1 ORDER BY sort_order, id`,
      [seriesId],
    ),
    query<{ slot_key: string; part_id: number; qty: number }>(`SELECT slot_key, listing_part_id::int AS part_id, qty FROM core.listing_series_fixed WHERE series_id = $1`, [seriesId]),
    query<{ id: number; sku: string; sku_auto: boolean; live: boolean; enabled: boolean; feat: string; linked: boolean; overrides: { fx?: Record<string, string>; fq?: Record<string, number> } }>(
      `SELECT id::int AS id, sku, sku_auto, live, enabled, feat, sku_id IS NOT NULL AS linked, overrides FROM core.listing_children WHERE series_id = $1 ORDER BY sort_order, id`,
      [seriesId],
    ),
    query<{ child_id: number; axis_id: number; part_id: number; qty: number }>(
      `SELECT x.child_id::int AS child_id, x.axis_id::int AS axis_id, x.listing_part_id::int AS part_id, x.qty
         FROM core.listing_child_parts x JOIN core.listing_children c ON c.id = x.child_id WHERE c.series_id = $1`,
      [seriesId],
    ),
    query<{ series_id: number; sku: string; enabled: boolean }>(
      `SELECT series_id::int AS series_id, sku, enabled FROM core.listing_children WHERE sku <> ''
       UNION ALL SELECT id::int, parent_sku, true FROM core.listing_series WHERE parent_sku <> ''`,
    ),
  ]);
  const st = settings[0];
  const categories: CompCategory[] = cats.map((c) => ({ key: c.key, name: c.name, partCategory: c.part_category, maxQty: c.max_qty, slots: c.slots }));
  const catBy = new Map(cats.map((c) => [c.key, c]));
  const partRow = new Map(parts.map((p) => [p.id, p]));
  const partMap = new Map<number, CompPart>(parts.map((p) => [p.id, { id: p.id, key: p.key, name: p.name, categoryKey: p.category_key }]));
  const comp: CompSeries = {
    name: s.name,
    axes: axes.map((a) => ({ id: a.id, key: a.key, name: a.name, categoryKey: a.category_key })),
    fixed: fixed.map((f) => ({ slotKey: f.slot_key, partId: f.part_id, qty: f.qty })),
    rules: s.rules,
  };
  const series: TplSeries = { name: s.name, code: s.code, warranty: s.warranty, vars: s.vars ?? [], skuTpl: s.sku_tpl };
  const desc: DescTpl = { bullets: [0, 1, 2, 3, 4].map((i) => String(s.descr?.bullets?.[i] ?? "")), highlight: String(s.descr?.highlight ?? ""), body: String(s.descr?.body ?? "") };
  const axisByKey = new Map(axes.map((a) => [`axis:${a.key}`, a]));
  const selBy = new Map<number, { axisId: number; partId: number; qty: number }[]>();
  for (const x of sel) selBy.set(x.child_id, [...(selBy.get(x.child_id) ?? []), { axisId: x.axis_id, partId: x.part_id, qty: x.qty }]);

  // 使える項目の名前（説明文の「知らない項目」の判定と、画面の一覧）
  const names = new Set<string>(["sku", "title", "特長", ...axes.map((a) => a.name), ...cats.map((c) => c.name)]);
  for (const c of categories) if (!axes.some((a) => a.category_key === c.key)) for (let i = 0; i < c.slots; i++) names.add(slotDefName(categories, i === 0 ? c.key : `${c.key}~${i + 1}`));
  const known = (key: string) => names.has(key.split(".")[0]) || seriesVar(series, st.brand, key) != null;

  // 親
  const parentAuto = s.parent_sku_auto && !s.parent_live;
  const parentSku = parentAuto ? autoParentSku(s.code, s.sku_tpl) || s.parent_sku : s.parent_sku;
  const parentResolve = makeResolver({ series, brand: st.brand, axes: [], slots: [], extra: { sku: parentSku } });
  const parentTitle = renderTpl(s.parent_title_tpl, parentResolve).text;

  // 子
  const rows = children.map((c) => {
    const r = resolveComposition(categories, partMap, comp, { sel: selBy.get(c.id) ?? [], overrides: c.overrides ?? {} });
    const input = {
      series,
      brand: st.brand,
      axes: r.slots
        .filter((x) => x.fromAxis)
        .map((x) => {
          const a = axisByKey.get(x.slotKey)!;
          const cat = catBy.get(a.category_key);
          return { name: a.name, categoryName: cat?.name ?? "", part: tplPart(partRow.get(x.partId)!), qty: x.qty, sum: cat?.sum_qty ?? false };
        }),
      slots: r.slots
        .filter((x) => !x.fromAxis)
        .map((x) => {
          const cat = catBy.get(x.categoryKey);
          return { defName: slotDefName(categories, x.slotKey), categoryName: cat?.name ?? "", part: tplPart(partRow.get(x.partId)!), qty: x.qty, sum: cat?.sum_qty ?? false };
        }),
    };
    // 登録済み・機種を作ってある子の SKU は固定（機種コード・出品とつながっているため）
    const auto = c.sku_auto && !c.live && !c.linked;
    const sku = auto ? skuFromTpl(s.sku_tpl, makeResolver(input), s.code) : c.sku;
    const t = renderTpl(s.title_tpl, makeResolver({ ...input, extra: { sku } }));
    const resolve = makeResolver({ ...input, extra: { sku, title: t.text } });
    const dv = descView(desc, resolve, known, c.feat, { bulletLimit: st.bullet_limit, highlightLimit: st.highlight_limit, bodyLimit: st.body_limit, bodyBreak: st.body_break });
    const varVals = input.axes.map((x) => (x.part.amazon || x.part.title || x.part.name) + (x.qty > 1 ? `×${x.qty}` : ""));
    const ctxParts = r.slots.map((x) => {
      const p = partRow.get(x.partId)!;
      return { key: p.key, name: p.name, code: p.code, partCategory: catBy.get(p.category_key)?.part_category ?? "other", image: p.image ?? {} };
    });
    const selKeys: Record<string, string> = {};
    for (const x of r.slots) if (x.fromAxis) selKeys[x.slotKey.slice(5)] = partRow.get(x.partId)!.key;
    return { c, sku, auto, title: t.text, titleMissing: t.missing, dv, resolve, ctxParts, selKeys, label: varVals.join(" / "), varKey: varVals.map((v) => v.normalize("NFKC").toLowerCase().replace(/\s+/g, "")).join("|"), complete: r.missingAxes.length === 0 };
  });
  // SKU の重なり（ほかのシリーズ・親も含めて。このシリーズは型どおりの SKU で数える）
  const skuCount = new Map<string, number>();
  const bump = (k: string) => k && skuCount.set(k, (skuCount.get(k) ?? 0) + 1);
  for (const x of allSkus) if (x.series_id !== seriesId && x.enabled) bump(x.sku);
  bump(parentSku);
  for (const r of rows) if (r.c.enabled) bump(r.sku);
  const keyCount = new Map<string, number>();
  for (const r of rows) if (r.c.enabled && r.complete) keyCount.set(r.varKey, (keyCount.get(r.varKey) ?? 0) + 1);

  const seriesIssues: string[] = [];
  if (!parentSku) seriesIssues.push("親 SKU が空です（シリーズコードを決めてください）。");
  else if ((skuCount.get(parentSku) ?? 0) > 1) seriesIssues.push(`親 SKU（${parentSku}）がほかの SKU と重なっています。`);
  const untitled = axes.filter((a) => !s.title_tpl.includes(`{${a.name}`) && new Set(rows.filter((r) => r.c.enabled).map((r) => (selBy.get(r.c.id) ?? []).find((x) => x.axisId === a.id)?.partId)).size > 1);
  if (untitled.length) seriesIssues.push(`タイトルの型に入っていないバリエーション項目：${untitled.map((a) => a.name).join("、")}（この項目だけちがう構成は同じタイトルになります）`);

  const ctx = new Map<number, ChildCtx>(rows.map((r) => [r.c.id, { sku: r.sku, title: r.title, resolve: r.resolve, known, parts: r.ctxParts, sel: r.selKeys }]));
  const entries = [
    ...axes.map((a) => ({ key: a.name, categoryName: catBy.get(a.category_key)?.name ?? "", partCategory: catBy.get(a.category_key)?.part_category ?? "other" })),
    ...categories
      .filter((c) => !axes.some((a) => a.category_key === c.key))
      .flatMap((c) => Array.from({ length: c.slots }, (_, i) => ({ key: slotDefName(categories, i === 0 ? c.key : `${c.key}~${i + 1}`), categoryName: c.name, partCategory: c.partCategory }))),
  ];
  const texts: SeriesTexts = {
    id: s.id,
    name: s.name,
    templates: { titleTpl: s.title_tpl, parentTitleTpl: s.parent_title_tpl, skuTpl: s.sku_tpl, desc },
    parent: { storedSku: s.parent_sku, sku: parentSku, auto: parentAuto, live: s.parent_live, title: parentTitle },
    tokens: [...names].filter((n) => n !== "sku" && n !== "title"),
    seriesIssues,
    titleLimit: st.title_limit,
    children: rows.map((r) => {
      const issues = r.c.enabled ? [...titleSkuIssues({ sku: r.sku, title: r.title, titleMissing: r.titleMissing }, skuCount, st.title_limit), ...r.dv.issues] : [];
      if (r.c.enabled && r.complete && (keyCount.get(r.varKey) ?? 0) > 1) issues.push({ level: "error", code: "vardup", message: "同じバリエーションの組み合わせが重複（Amazon での値が同じ）" });
      return { id: r.c.id, enabled: r.c.enabled, live: r.c.live, storedSku: r.c.sku, sku: r.sku, skuAuto: r.auto, title: r.title, desc: r.dv, feat: r.c.feat, label: r.label, issues };
    }),
  };
  return {
    texts,
    ctx,
    parentResolve,
    series: { images: s.images ?? {}, imageGen: s.image_gen ?? {}, axisKeys: axes.map((a) => a.key), name: s.name, warranty: s.warranty },
    imageShared: st.image_shared ?? {},
    entries,
  };
}

/** 型どおりの SKU（自動の子・親）を保存する。機種コードや出品のひもづけはセラー SKU で行うので、変わる数を先に画面で見せる */
export async function alignSkus(userId: number, seriesId: number): Promise<{ ok: boolean; message: string }> {
  const t = await getSeriesTexts(seriesId);
  if (!t) return { ok: false, message: "そのシリーズはありません。" };
  const todo = t.children.filter((c) => c.skuAuto && c.sku && c.sku !== c.storedSku && /^[!-~]{1,40}$/.test(c.sku));
  const parent = t.parent.auto && t.parent.sku && t.parent.sku !== t.parent.storedSku && /^[!-~]{1,40}$/.test(t.parent.sku);
  if (todo.length === 0 && !parent) return { ok: false, message: "型とちがう SKU はありません。" };
  const go = todo;
  await withActor({ kind: "user", userId }, async (c) => {
    for (const x of go) await c.query(`UPDATE core.listing_children SET sku = $2 WHERE id = $1`, [x.id, x.sku]);
    if (parent) await c.query(`UPDATE core.listing_series SET parent_sku = $2 WHERE id = $1`, [seriesId, t.parent.sku]);
  });
  return { ok: true, message: `SKU ${go.length} 件${parent ? "と親 SKU" : ""}を型どおりにしました。` };
}

const LIMIT = { tpl: 1000, sku: 300, line: 2000, body: 10000 };

/** シリーズの型（タイトル・親のタイトル・SKU・説明文）を保存する */
export async function saveSeriesTemplates(
  userId: number,
  seriesId: number,
  t: { titleTpl: string; parentTitleTpl: string; skuTpl: string; bullets: string[]; highlight: string; body: string },
): Promise<{ ok: boolean; message: string }> {
  if (t.titleTpl.length > LIMIT.tpl || t.parentTitleTpl.length > LIMIT.tpl || t.skuTpl.length > LIMIT.sku) return { ok: false, message: "型が長すぎます。" };
  if (t.bullets.length > 5 || t.bullets.some((b) => b.length > LIMIT.line) || t.highlight.length > LIMIT.line || t.body.length > LIMIT.body) return { ok: false, message: "説明文の型が長すぎます。" };
  const descr = { bullets: [0, 1, 2, 3, 4].map((i) => t.bullets[i] ?? ""), highlight: t.highlight, body: t.body };
  const n = await withActor({ kind: "user", userId }, async (c) =>
    (
      await c.query(`UPDATE core.listing_series SET title_tpl = $2, parent_title_tpl = $3, sku_tpl = $4, descr = descr || $5::jsonb WHERE id = $1`, [
        seriesId,
        t.titleTpl,
        t.parentTitleTpl,
        t.skuTpl,
        JSON.stringify(descr),
      ])
    ).rowCount,
  );
  return n === 1 ? { ok: true, message: "型を保存しました。" } : { ok: false, message: "そのシリーズはありません。" };
}

/** 構成ごとの {特長} の文 */
export async function setChildFeat(userId: number, childId: number, feat: string): Promise<{ ok: boolean; message: string }> {
  if (feat.length > 2000) return { ok: false, message: "特長は2,000文字までです。" };
  const n = await withActor({ kind: "user", userId }, async (c) => (await c.query(`UPDATE core.listing_children SET feat = $2 WHERE id = $1`, [childId, feat])).rowCount);
  return n === 1 ? { ok: true, message: "特長を保存しました。" } : { ok: false, message: "その構成はありません。" };
}
