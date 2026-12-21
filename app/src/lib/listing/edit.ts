import "server-only";
import type { PoolClient } from "pg";
import { query, withActor } from "@/lib/db";
import { cleanName, comboSig, combos, EDIT_LIMITS, newKey, parseRule, yenOrNull, type RuleInput } from "@/lib/listing/edit-calc";
import { resolveComposition, type CompCategory, type CompPart } from "@/lib/listing/composition-calc";
import type { LedgerRule } from "@/lib/listing/ledger-import-calc";

// 出品台帳をアプリで直す（前の台帳の編集をアプリに移したもの。仕様書 F15）。
//   ・どれも人の操作として監査ログに残る（withActor）。直したら listing_settings.app_edited_at を今にする
//   ・機種を作った子（sku_id あり）・Amazon に登録済みの子は消さない（「出品しない」にする）

export type R = { ok: boolean; message: string };
const SKU_RE = /^[!-~]{0,40}$/;
const CODE_RE = /^[A-Za-z0-9_.-]{0,30}$/;
const SCODE_RE = /^[A-Za-z0-9_-]{0,30}$/;
const MAX_YEN = 99_999_999;

async function edited(c: PoolClient) {
  await c.query(`UPDATE core.listing_settings SET app_edited_at = now() WHERE id = 1`);
}
async function write<T>(userId: number, f: (c: PoolClient) => Promise<T>): Promise<T> {
  return withActor({ kind: "user", userId }, async (c) => {
    const r = await f(c);
    await edited(c);
    return r;
  });
}

// ---------- 読む ----------

export type EditData = {
  series: {
    id: number; key: string; name: string; code: string; parentSku: string; productType: string; variationTheme: string; warranty: string;
    extraCost: number; defaultQty: number | null; titleTpl: string; parentTitleTpl: string; skuTpl: string;
  };
  categories: { key: string; name: string; maxQty: number; slots: number }[];
  axes: { id: number; key: string; name: string; categoryKey: string }[];
  partsByCat: Record<string, { id: number; key: string; name: string; active: boolean }[]>;
  /** 子 id → 項目 id → 部品 */
  sel: Record<number, Record<number, { partId: number; qty: number }>>;
  fixed: { slotKey: string; partId: number; qty: number }[];
  /** 固定の部品の枠（項目に使っていない種類） */
  slots: { key: string; categoryKey: string; label: string }[];
  rules: LedgerRule[];
};

export async function getEditData(seriesId: number): Promise<EditData | null> {
  const [s] = await query<{
    id: number; key: string; name: string; code: string; parent_sku: string; product_type: string; variation_theme: string; warranty: string;
    extra_cost: string; default_qty: number | null; title_tpl: string; parent_title_tpl: string; sku_tpl: string; rules: LedgerRule[];
  }>(`SELECT id::int AS id, key, name, code, parent_sku, product_type, variation_theme, warranty, extra_cost, default_qty, title_tpl, parent_title_tpl, sku_tpl, rules
        FROM core.listing_series WHERE id = $1`, [seriesId]);
  if (!s) return null;
  const [cats, axes, parts, sel, fixed] = await Promise.all([
    query<{ key: string; name: string; max_qty: number; slots: number }>(`SELECT key, name, max_qty, slots FROM core.listing_categories ORDER BY sort_order, key`),
    query<{ id: number; key: string; name: string; category_key: string }>(`SELECT id::int AS id, key, name, category_key FROM core.listing_axes WHERE series_id = $1 ORDER BY sort_order, id`, [seriesId]),
    query<{ id: number; key: string; name: string; category_key: string; active: boolean }>(`SELECT id::int AS id, key, name, category_key, active FROM core.listing_parts ORDER BY sort_order, id`),
    query<{ child_id: number; axis_id: number; part_id: number; qty: number }>(
      `SELECT x.child_id::int AS child_id, x.axis_id::int AS axis_id, x.listing_part_id::int AS part_id, x.qty
         FROM core.listing_child_parts x JOIN core.listing_children ch ON ch.id = x.child_id WHERE ch.series_id = $1`, [seriesId]),
    query<{ slot_key: string; part_id: number; qty: number }>(`SELECT slot_key, listing_part_id::int AS part_id, qty FROM core.listing_series_fixed WHERE series_id = $1 ORDER BY slot_key`, [seriesId]),
  ]);
  const partsByCat: EditData["partsByCat"] = {};
  for (const p of parts) (partsByCat[p.category_key] ??= []).push({ id: p.id, key: p.key, name: p.name, active: p.active });
  const selBy: EditData["sel"] = {};
  for (const x of sel) (selBy[x.child_id] ??= {})[x.axis_id] = { partId: x.part_id, qty: x.qty };
  const axisCats = new Set(axes.map((a) => a.category_key));
  const slots: EditData["slots"] = [];
  for (const c of cats) {
    if (axisCats.has(c.key)) continue;
    for (let i = 0; i < c.slots; i++) slots.push({ key: i === 0 ? c.key : `${c.key}~${i + 1}`, categoryKey: c.key, label: i === 0 ? c.name : `${c.name}${i + 1}` });
  }
  return {
    series: {
      id: s.id, key: s.key, name: s.name, code: s.code, parentSku: s.parent_sku, productType: s.product_type, variationTheme: s.variation_theme, warranty: s.warranty,
      extraCost: Number(s.extra_cost), defaultQty: s.default_qty, titleTpl: s.title_tpl, parentTitleTpl: s.parent_title_tpl, skuTpl: s.sku_tpl,
    },
    categories: cats.map((c) => ({ key: c.key, name: c.name, maxQty: c.max_qty, slots: c.slots })),
    axes: axes.map((a) => ({ id: a.id, key: a.key, name: a.name, categoryKey: a.category_key })),
    partsByCat,
    sel: selBy,
    fixed: fixed.map((f) => ({ slotKey: f.slot_key, partId: f.part_id, qty: f.qty })),
    slots,
    rules: Array.isArray(s.rules) ? s.rules : [],
  };
}

// ---------- 子の構成 ----------

async function seriesOfChildren(c: PoolClient, ids: number[]): Promise<number[]> {
  return (await c.query<{ s: number }>(`SELECT DISTINCT series_id::int AS s FROM core.listing_children WHERE id = ANY($1::bigint[])`, [ids])).rows.map((r) => r.s);
}

/** 出品する／しない（まとめて） */
export async function setChildrenEnabled(userId: number, seriesId: number, ids: number[], enabled: boolean): Promise<R> {
  if (ids.length === 0 || ids.length > 2000) return { ok: false, message: "構成を選んでください。" };
  const n = await write(userId, async (c) => (await c.query(`UPDATE core.listing_children SET enabled = $3 WHERE series_id = $1 AND id = ANY($2::bigint[]) AND enabled <> $3`, [seriesId, ids, enabled])).rowCount ?? 0);
  return { ok: true, message: `${n} 件を「${enabled ? "出品する" : "出品しない"}」にしました。` };
}

/** セラー SKU を手で決める（空なら型から作る「自動」に戻す）。ほかの構成と同じ SKU にはしない */
export async function setChildSku(userId: number, childId: number, sku: unknown): Promise<R> {
  const v = typeof sku === "string" ? sku.normalize("NFKC").trim() : "";
  if (!SKU_RE.test(v)) return { ok: false, message: "SKU は半角の英数字・記号で40文字までにしてください。" };
  if (v) {
    const [dup] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.listing_children WHERE sku = $1 AND id <> $2`, [v, childId]);
    if (dup.n > 0) return { ok: false, message: `SKU「${v}」はほかの構成で使っています。` };
  }
  const n = await write(userId, async (c) =>
    v
      ? (await c.query(`UPDATE core.listing_children SET sku = $2, sku_auto = false WHERE id = $1`, [childId, v])).rowCount
      : (await c.query(`UPDATE core.listing_children SET sku_auto = true WHERE id = $1`, [childId])).rowCount,
  );
  return n === 1 ? { ok: true, message: v ? `SKU を ${v} にしました。` : "SKU を型から作るようにしました（「タイトル・SKU・説明文」でそろえます）。" } : { ok: false, message: "その構成はありません。" };
}

/** この構成だけの原価の調整（円。マイナスも可） */
export async function setChildAdj(userId: number, childId: number, adj: unknown): Promise<R> {
  const v = yenOrNull(adj, -10_000_000, 10_000_000);
  if (v === "bad") return { ok: false, message: "原価の調整は円の整数で入れてください。" };
  const n = await write(userId, async (c) => (await c.query(`UPDATE core.listing_children SET adj = $2 WHERE id = $1`, [childId, v ?? 0])).rowCount);
  return n === 1 ? { ok: true, message: "原価の調整を保存しました。" } : { ok: false, message: "その構成はありません。" };
}

/** 構成の項目の部品を変える（同じシリーズに同じ組み合わせがあれば変えない） */
export async function setChildPart(userId: number, childId: number, axisId: number, partId: number, qty: number = 1): Promise<R> {
  const [x] = await query<{ series_id: number; category_key: string; max_qty: number; part_cat: string | null }>(
    `SELECT ch.series_id::int AS series_id, a.category_key, k.max_qty, (SELECT category_key FROM core.listing_parts WHERE id = $3) AS part_cat
       FROM core.listing_children ch JOIN core.listing_axes a ON a.id = $2 AND a.series_id = ch.series_id JOIN core.listing_categories k ON k.key = a.category_key
      WHERE ch.id = $1`,
    [childId, axisId, partId],
  );
  if (!x) return { ok: false, message: "その構成か項目はありません。" };
  if (x.part_cat !== x.category_key) return { ok: false, message: "その項目の種類の部品を選んでください。" };
  if (!Number.isInteger(qty) || qty < 1 || qty > x.max_qty) return { ok: false, message: `数は 1〜${x.max_qty} にしてください。` };
  const sels = await query<{ child_id: number; axis_id: number; part_id: number }>(
    `SELECT x.child_id::int AS child_id, x.axis_id::int AS axis_id, x.listing_part_id::int AS part_id FROM core.listing_child_parts x
       JOIN core.listing_children ch ON ch.id = x.child_id WHERE ch.series_id = $1`, [x.series_id]);
  const by = new Map<number, { axisId: number; partId: number }[]>();
  for (const r of sels) (by.get(r.child_id) ?? by.set(r.child_id, []).get(r.child_id)!).push({ axisId: r.axis_id, partId: r.part_id });
  const mine = (by.get(childId) ?? []).filter((s) => s.axisId !== axisId).concat({ axisId, partId });
  const sig = comboSig(mine);
  for (const [id, s] of by) if (id !== childId && comboSig(s) === sig) return { ok: false, message: "同じ組み合わせの構成がもうあります。" };
  await write(userId, (c) =>
    c.query(
      `INSERT INTO core.listing_child_parts (child_id, axis_id, listing_part_id, qty) VALUES ($1, $2, $3, $4)
       ON CONFLICT (child_id, axis_id) DO UPDATE SET listing_part_id = EXCLUDED.listing_part_id, qty = EXCLUDED.qty`,
      [childId, axisId, partId, qty],
    ),
  );
  return { ok: true, message: "部品を変えました。機種を作ってある構成は、シリーズの「機種と構成表をそろえる」で機種にも反映します。" };
}

/** 項目ごとに選んだ部品の組み合わせを、まとめて子の構成にする（今ある組み合わせ・ルールで作らないものは飛ばす） */
export async function addChildren(userId: number, seriesId: number, picks: { axisId: number; partIds: number[] }[]): Promise<R> {
  const d = await getEditData(seriesId);
  if (!d) return { ok: false, message: "そのシリーズはありません。" };
  if (d.axes.length === 0) return { ok: false, message: "先に「シリーズの設定」でバリエーション項目を足してください。" };
  const byAxis = new Map(picks.map((p) => [p.axisId, p.partIds]));
  const full = d.axes.map((a) => ({ axisId: a.id, partIds: (byAxis.get(a.id) ?? []).filter((id) => (d.partsByCat[a.categoryKey] ?? []).some((p) => p.id === id)) }));
  const missing = full.filter((p) => p.partIds.length === 0).map((p) => d.axes.find((a) => a.id === p.axisId)!.name);
  if (missing.length) return { ok: false, message: `部品を選んでいない項目があります：${missing.join("・")}` };
  const all = combos(full);
  if (all === null) return { ok: false, message: `組み合わせが ${EDIT_LIMITS.combos} 件を超えます。選ぶ部品を減らしてください。` };
  const have = new Set(Object.values(d.sel).map((m) => comboSig(Object.entries(m).map(([a, v]) => ({ axisId: Number(a), partId: v.partId })))));
  const cats: CompCategory[] = (await query<{ key: string; name: string; part_category: string; max_qty: number; slots: number }>(`SELECT key, name, part_category, max_qty, slots FROM core.listing_categories`)).map((c) => ({ key: c.key, name: c.name, partCategory: c.part_category, maxQty: c.max_qty, slots: c.slots }));
  const parts = new Map<number, CompPart>(Object.values(d.partsByCat).flat().map((p) => [p.id, { id: p.id, key: p.key, name: p.name, categoryKey: Object.entries(d.partsByCat).find(([, v]) => v.includes(p))![0] }]));
  const comp = { name: d.series.name, axes: d.axes, fixed: d.fixed, rules: d.rules };
  let skippedRule = 0;
  const todo = all.filter((sel) => {
    if (have.has(comboSig(sel))) return false;
    if (resolveComposition(cats, parts, comp, { sel: sel.map((s) => ({ ...s, qty: 1 })), overrides: {} }).excluded) {
      skippedRule += 1;
      return false;
    }
    return true;
  });
  if (todo.length === 0) return { ok: false, message: `作る構成はありません（今ある組み合わせ ${all.length - skippedRule} 件・ルールで作らない ${skippedRule} 件）。` };
  await write(userId, async (c) => {
    const [{ m }] = (await c.query<{ m: number }>(`SELECT coalesce(max(sort_order), 0)::int AS m FROM core.listing_children WHERE series_id = $1`, [seriesId])).rows;
    let i = 0;
    for (const sel of todo) {
      i += 1;
      const key = newKey("c", Date.now() + i);
      const {
        rows: [{ id }],
      } = await c.query<{ id: number }>(`INSERT INTO core.listing_children (series_id, key, sort_order) VALUES ($1, $2, $3) RETURNING id::int AS id`, [seriesId, key, m + i]);
      for (const s of sel) await c.query(`INSERT INTO core.listing_child_parts (child_id, axis_id, listing_part_id, qty) VALUES ($1, $2, $3, 1)`, [id, s.axisId, s.partId]);
    }
  });
  return { ok: true, message: `${todo.length} 件の構成を作りました${skippedRule ? `（ルールで作らない ${skippedRule} 件は飛ばしました）` : ""}。SKU・タイトルは「タイトル・SKU・説明文」でそろえます。` };
}

/** 構成を消す。機種を作った・Amazon に登録済みのものは消さずに「出品しない」にする */
export async function deleteChildren(userId: number, seriesId: number, ids: number[]): Promise<R> {
  if (ids.length === 0 || ids.length > 2000) return { ok: false, message: "構成を選んでください。" };
  const r = await write(userId, async (c) => {
    if ((await seriesOfChildren(c, ids)).some((s) => s !== seriesId)) return null;
    const del = (await c.query(`DELETE FROM core.listing_children WHERE series_id = $1 AND id = ANY($2::bigint[]) AND sku_id IS NULL AND NOT live`, [seriesId, ids])).rowCount ?? 0;
    const off = (await c.query(`UPDATE core.listing_children SET enabled = false WHERE series_id = $1 AND id = ANY($2::bigint[]) AND enabled`, [seriesId, ids])).rowCount ?? 0;
    return { del, off };
  });
  if (!r) return { ok: false, message: "ほかのシリーズの構成がまざっています。" };
  return { ok: true, message: `${r.del} 件を消しました${r.off ? `。機種を作った・登録済みの ${r.off} 件は消さずに「出品しない」にしました` : ""}。` };
}

// ---------- 部品（パーツ原価） ----------

export async function updatePart(userId: number, partId: number, f: { name?: unknown; code?: unknown; titleText?: unknown; estCost?: unknown; active?: unknown }): Promise<R> {
  const sets: string[] = [];
  const vals: unknown[] = [partId];
  const add = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (f.name !== undefined) {
    const n = cleanName(f.name);
    if (!n) return { ok: false, message: "名前を1〜100文字で入れてください。" };
    add("name", n);
  }
  if (f.code !== undefined) {
    const v = typeof f.code === "string" ? f.code.normalize("NFKC").trim() : "";
    if (!CODE_RE.test(v)) return { ok: false, message: "コードは半角の英数字と . _ - で30文字までにしてください。" };
    add("code", v);
    add("code_auto", v === "");
  }
  if (f.titleText !== undefined) {
    const v = typeof f.titleText === "string" ? f.titleText.normalize("NFKC").trim() : "";
    if (v.length > 100) return { ok: false, message: "タイトルでの書き方は100文字までにしてください。" };
    add("title_text", v);
  }
  if (f.estCost !== undefined) {
    const v = yenOrNull(f.estCost, 0, MAX_YEN);
    if (v === "bad") return { ok: false, message: "見込みの仕入単価は0円以上の整数で入れてください。" };
    add("est_cost", v);
  }
  if (f.active !== undefined) add("active", f.active === true);
  if (sets.length === 0) return { ok: false, message: "直す内容がありません。" };
  const n = await write(userId, async (c) => (await c.query(`UPDATE core.listing_parts SET ${sets.join(", ")} WHERE id = $1`, vals)).rowCount);
  return n === 1 ? { ok: true, message: "部品を保存しました。" } : { ok: false, message: "その部品はありません。" };
}

export async function addPart(userId: number, categoryKey: unknown, name: unknown, estCost: unknown): Promise<R> {
  const n = cleanName(name);
  if (!n) return { ok: false, message: "名前を1〜100文字で入れてください。" };
  const cost = yenOrNull(estCost, 0, MAX_YEN);
  if (cost === "bad") return { ok: false, message: "見込みの仕入単価は0円以上の整数で入れてください。" };
  const [cat] = await query<{ key: string }>(`SELECT key FROM core.listing_categories WHERE key = $1`, [typeof categoryKey === "string" ? categoryKey : ""]);
  if (!cat) return { ok: false, message: "部品の種類を選んでください。" };
  const [dup] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.listing_parts WHERE category_key = $1 AND name = $2`, [cat.key, n]);
  if (dup.n > 0) return { ok: false, message: `「${n}」はもうあります。` };
  await write(userId, (c) =>
    c.query(
      `INSERT INTO core.listing_parts (key, category_key, name, est_cost, sort_order)
       VALUES ($1, $2, $3, $4, (SELECT coalesce(max(sort_order), 0) + 1 FROM core.listing_parts WHERE category_key = $2))`,
      [newKey("p"), cat.key, n, cost],
    ),
  );
  return { ok: true, message: `「${n}」を足しました。` };
}

// ---------- シリーズの設定 ----------

export async function createSeries(userId: number, name: unknown): Promise<R & { id?: number }> {
  const n = cleanName(name);
  if (!n) return { ok: false, message: "シリーズの名前を1〜100文字で入れてください。" };
  const id = await write(userId, async (c) =>
    (await c.query<{ id: number }>(
      `INSERT INTO core.listing_series (key, name, sort_order) VALUES ($1, $2, (SELECT coalesce(max(sort_order), 0) + 1 FROM core.listing_series)) RETURNING id::int AS id`,
      [newKey("s"), n],
    )).rows[0].id,
  );
  return { ok: true, message: `シリーズ「${n}」を作りました。項目と部品を決めてください。`, id };
}

const TEXT_FIELDS = { productType: ["product_type", 100], variationTheme: ["variation_theme", 200], warranty: ["warranty", 40], titleTpl: ["title_tpl", 1000], parentTitleTpl: ["parent_title_tpl", 1000], skuTpl: ["sku_tpl", 300] } as const;

export async function updateSeries(userId: number, seriesId: number, f: Record<string, unknown>): Promise<R> {
  const sets: string[] = [];
  const vals: unknown[] = [seriesId];
  const add = (col: string, v: unknown) => {
    vals.push(v);
    sets.push(`${col} = $${vals.length}`);
  };
  if (f.name !== undefined) {
    const n = cleanName(f.name);
    if (!n) return { ok: false, message: "シリーズの名前を1〜100文字で入れてください。" };
    add("name", n);
  }
  if (f.code !== undefined) {
    const v = typeof f.code === "string" ? f.code.normalize("NFKC").trim() : "";
    if (!SCODE_RE.test(v)) return { ok: false, message: "シリーズのコードは半角の英数字と _ - で30文字までにしてください。" };
    add("code", v);
    add("code_auto", v === "");
  }
  if (f.parentSku !== undefined) {
    const v = typeof f.parentSku === "string" ? f.parentSku.normalize("NFKC").trim() : "";
    if (!SKU_RE.test(v)) return { ok: false, message: "親 SKU は半角の英数字・記号で40文字までにしてください。" };
    add("parent_sku", v);
    add("parent_sku_auto", v === "");
  }
  for (const [k, [col, max]] of Object.entries(TEXT_FIELDS)) {
    if (f[k] === undefined) continue;
    const v = typeof f[k] === "string" ? (f[k] as string).replace(/\r\n/g, "\n") : "";
    if (v.length > max) return { ok: false, message: `${col} は ${max} 文字までにしてください。` };
    add(col, k === "titleTpl" || k === "parentTitleTpl" || k === "skuTpl" ? v : v.trim());
  }
  if (f.extraCost !== undefined) {
    const v = yenOrNull(f.extraCost, -10_000_000, 10_000_000);
    if (v === "bad") return { ok: false, message: "シリーズの原価の加算は円の整数で入れてください。" };
    add("extra_cost", v ?? 0);
  }
  if (f.defaultQty !== undefined) {
    const v = yenOrNull(f.defaultQty, 0, 999);
    if (v === "bad") return { ok: false, message: "在庫ファイルの数は 0〜999 にしてください。" };
    add("default_qty", v);
  }
  if (sets.length === 0) return { ok: false, message: "直す内容がありません。" };
  const n = await write(userId, async (c) => (await c.query(`UPDATE core.listing_series SET ${sets.join(", ")} WHERE id = $1`, vals)).rowCount);
  return n === 1 ? { ok: true, message: "シリーズの設定を保存しました。" } : { ok: false, message: "そのシリーズはありません。" };
}

export async function addAxis(userId: number, seriesId: number, name: unknown, categoryKey: unknown): Promise<R> {
  const n = cleanName(name, 40);
  if (!n) return { ok: false, message: "項目の名前を1〜40文字で入れてください。" };
  const d = await getEditData(seriesId);
  if (!d) return { ok: false, message: "そのシリーズはありません。" };
  if (d.axes.length >= EDIT_LIMITS.axes) return { ok: false, message: `項目は ${EDIT_LIMITS.axes} までです。` };
  if (!d.categories.some((c) => c.key === categoryKey)) return { ok: false, message: "部品の種類を選んでください。" };
  if (d.axes.some((a) => a.name === n)) return { ok: false, message: `項目「${n}」はもうあります。` };
  if (d.axes.some((a) => a.categoryKey === categoryKey)) return { ok: false, message: "その種類の項目はもうあります。" };
  if (Object.keys(d.sel).length > 0 || (await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.listing_children WHERE series_id = $1`, [seriesId]))[0].n > 0)
    return { ok: false, message: "子の構成があるシリーズには項目を足せません（今の構成のその項目が空になるため）。新しいシリーズを作るか、構成を消してから足してください。" };
  await write(userId, (c) =>
    c.query(
      `INSERT INTO core.listing_axes (series_id, key, name, category_key, sort_order) VALUES ($1, $2, $3, $4, (SELECT coalesce(max(sort_order), 0) + 1 FROM core.listing_axes WHERE series_id = $1))`,
      [seriesId, newKey("a"), n, categoryKey],
    ),
  );
  // 項目にした種類の固定の部品は外す（項目で選ぶため）
  await write(userId, (c) => c.query(`DELETE FROM core.listing_series_fixed WHERE series_id = $1 AND split_part(slot_key, '~', 1) = $2`, [seriesId, categoryKey]));
  return { ok: true, message: `項目「${n}」を足しました。` };
}

export async function renameAxis(userId: number, seriesId: number, axisId: number, name: unknown): Promise<R> {
  const n = cleanName(name, 40);
  if (!n) return { ok: false, message: "項目の名前を1〜40文字で入れてください。" };
  const [dup] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.listing_axes WHERE series_id = $1 AND name = $2 AND id <> $3`, [seriesId, n, axisId]);
  if (dup.n > 0) return { ok: false, message: `項目「${n}」はもうあります。` };
  const k = await write(userId, async (c) => (await c.query(`UPDATE core.listing_axes SET name = $3 WHERE id = $2 AND series_id = $1`, [seriesId, axisId, n])).rowCount);
  return k === 1 ? { ok: true, message: "項目の名前を変えました。" } : { ok: false, message: "その項目はありません。" };
}

export async function deleteAxis(userId: number, seriesId: number, axisId: number): Promise<R> {
  const [used] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.listing_children WHERE series_id = $1`, [seriesId]);
  if (used.n > 0) return { ok: false, message: "子の構成があるシリーズの項目は外せません（組み合わせが重なるため）。" };
  const k = await write(userId, async (c) => (await c.query(`DELETE FROM core.listing_axes WHERE id = $2 AND series_id = $1`, [seriesId, axisId])).rowCount);
  return k === 1 ? { ok: true, message: "項目を外しました。" } : { ok: false, message: "その項目はありません。" };
}

/** 固定の部品（枠ごと）。部品を空にすると枠を空ける */
export async function setFixed(userId: number, seriesId: number, slotKey: unknown, partId: number | null, qty: number): Promise<R> {
  const d = await getEditData(seriesId);
  if (!d) return { ok: false, message: "そのシリーズはありません。" };
  const slot = d.slots.find((s) => s.key === slotKey);
  if (!slot) return { ok: false, message: "その枠はありません。" };
  if (partId === null) {
    await write(userId, (c) => c.query(`DELETE FROM core.listing_series_fixed WHERE series_id = $1 AND slot_key = $2`, [seriesId, slot.key]));
    return { ok: true, message: `${slot.label} を空にしました。` };
  }
  if (!(d.partsByCat[slot.categoryKey] ?? []).some((p) => p.id === partId)) return { ok: false, message: "その枠の種類の部品を選んでください。" };
  const max = d.categories.find((c) => c.key === slot.categoryKey)?.maxQty ?? 1;
  if (!Number.isInteger(qty) || qty < 1 || qty > max) return { ok: false, message: `数は 1〜${max} にしてください。` };
  await write(userId, (c) =>
    c.query(
      `INSERT INTO core.listing_series_fixed (series_id, slot_key, listing_part_id, qty) VALUES ($1, $2, $3, $4)
       ON CONFLICT (series_id, slot_key) DO UPDATE SET listing_part_id = EXCLUDED.listing_part_id, qty = EXCLUDED.qty`,
      [seriesId, slot.key, partId, qty],
    ),
  );
  return { ok: true, message: `${slot.label} を保存しました。` };
}

export async function addRule(userId: number, seriesId: number, input: RuleInput): Promise<R> {
  const d = await getEditData(seriesId);
  if (!d) return { ok: false, message: "そのシリーズはありません。" };
  if (d.rules.length >= EDIT_LIMITS.rules) return { ok: false, message: `ルールは ${EDIT_LIMITS.rules} までです。` };
  const partCat = new Map(Object.entries(d.partsByCat).flatMap(([cat, ps]) => ps.map((p) => [p.key, cat] as const)));
  const r = parseRule(
    input,
    { axes: d.axes, partCat, slots: new Map(d.slots.map((s) => [s.key, s.categoryKey])), maxQty: (slot) => d.categories.find((c) => c.key === slot.split("~")[0])?.maxQty ?? 1 },
    newKey("r"),
  );
  if (!r.ok) return r;
  await write(userId, (c) => c.query(`UPDATE core.listing_series SET rules = rules || $2::jsonb WHERE id = $1`, [seriesId, JSON.stringify([r.rule])]));
  return { ok: true, message: "ルールを足しました。" };
}

export async function deleteRule(userId: number, seriesId: number, key: unknown): Promise<R> {
  const k = typeof key === "string" ? key : "";
  const n = await write(userId, async (c) =>
    (await c.query(
      `UPDATE core.listing_series SET rules = coalesce((SELECT jsonb_agg(r) FROM jsonb_array_elements(rules) r WHERE r ->> 'key' <> $2), '[]'::jsonb)
        WHERE id = $1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(rules) r WHERE r ->> 'key' = $2)`,
      [seriesId, k],
    )).rowCount,
  );
  return n === 1 ? { ok: true, message: "ルールを外しました。" } : { ok: false, message: "そのルールはありません。" };
}

/** 取り込み直してよいか：アプリで直したのが最後の取り込みより後なら、確かめてから */
export async function importNeedsConfirm(): Promise<boolean> {
  const [r] = await query<{ need: boolean }>(
    `SELECT (s.app_edited_at IS NOT NULL AND (s.app_edited_at > coalesce((SELECT max(imported_at) FROM core.listing_imports), '-infinity'))) AS need FROM core.listing_settings s WHERE id = 1`,
  );
  return r?.need ?? false;
}
