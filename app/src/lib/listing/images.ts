import "server-only";
import { query, withActor } from "@/lib/db";
import { existingProducts, listMaterials, type MaterialRow } from "@/lib/listing/files";
import { GEN_NAMES, genDefaults, genPlan, genView, imagesFor, SLOTS, type GenItem, type GenKind } from "@/lib/listing/imagegen-calc";
import { computeSeries } from "@/lib/listing/texts";

// 出品台帳の商品画像（画面：/listing/series/[id]/images、/listing/media）。決め方は imagegen-calc.ts、描くのは画面（imggen.ts）。

export type ImagePlanItem = Pick<GenItem, "kind" | "slot" | "name" | "who" | "data" | "warn"> & { label: string; skus: string[]; exists: boolean };

export type SeriesImages = {
  id: number;
  name: string;
  genOn: boolean;
  items: ImagePlanItem[];
  lacks: { kind: GenKind; label: string; need: string; whos: string[]; count: number }[];
  /** 構成ごとの位置 → 画像（あるか） */
  children: { id: number; sku: string; slots: Record<string, { name: string; exists: boolean } | undefined> }[];
  /** 手で作った画像（台帳の割り当てで使っている名前） */
  manual: { name: string; exists: boolean }[];
};

export async function getSeriesImages(seriesId: number): Promise<SeriesImages | null> {
  const r = await computeSeries(seriesId);
  if (!r) return null;
  const materials = new Set((await query<{ name: string }>(`SELECT name FROM core.listing_files WHERE purpose = 'material'`)).map((x) => x.name));
  const genOn = r.series.imageGen.on === true;
  const views = r.texts.children
    .filter((c) => c.enabled)
    .map((c) => {
      const x = r.ctx.get(c.id)!;
      const gen = genView({
        gen: r.series.imageGen,
        imageShared: r.imageShared,
        seriesName: r.series.name,
        sku: x.sku,
        resolve: x.resolve,
        known: x.known,
        parts: x.parts,
        hasPhoto: (ref) => materials.has(ref),
      });
      return { id: c.id, sku: x.sku, gen, files: imagesFor(r.series.images, r.series.axisKeys, x.sel, gen) };
    });
  const plan = genPlan(views);
  const generated = new Set(plan.items.map((i) => i.name));
  const allNames = [...new Set(views.flatMap((v) => Object.values(v.files)))];
  const have = await existingProducts(allNames);
  const manual = allNames.filter((n) => !generated.has(n) && !/^(main|hero|cpu|gpu|spec)_/.test(n)).sort();
  return {
    id: r.texts.id,
    name: r.texts.name,
    genOn,
    items: plan.items.map((i) => ({ kind: i.kind, slot: i.slot, name: i.name, who: i.who, data: i.data, warn: i.warn, label: GEN_NAMES[i.kind], skus: i.skus, exists: have.has(i.name) })),
    lacks: plan.lacks.map((l) => ({ ...l, label: GEN_NAMES[l.kind] })),
    children: views.map((v) => ({
      id: v.id,
      sku: v.sku,
      slots: Object.fromEntries(SLOTS.map((s) => [s, v.files[s] ? { name: v.files[s], exists: have.has(v.files[s]) } : undefined])),
    })),
    manual: manual.map((n) => ({ name: n, exists: have.has(n) })),
  };
}

/** 画像の設定がないシリーズに、台帳と同じ初期値を入れる */
export async function setGenDefaults(userId: number, seriesId: number): Promise<{ ok: boolean; message: string }> {
  const r = await computeSeries(seriesId);
  if (!r) return { ok: false, message: "そのシリーズはありません。" };
  if (r.series.imageGen.on === true) return { ok: false, message: "画像の設定はもうあります。" };
  const g = genDefaults(r.entries, r.series.warranty);
  await withActor({ kind: "user", userId }, async (c) => {
    await c.query(`UPDATE core.listing_series SET image_gen = $2 WHERE id = $1`, [seriesId, JSON.stringify(g)]);
  });
  return { ok: true, message: "画像の設定を初期値で作りました。" };
}

const isRef = async (ref: string) => ref === "" || (await query(`SELECT 1 FROM core.listing_files WHERE name = $1 AND purpose = 'material'`, [ref])).length === 1;

/** 出品用の部品（ケース・CPU・グラボ）の写真を選ぶ（素材の名前。空なら外す） */
export async function setPartPhoto(userId: number, partId: number, ref: string): Promise<{ ok: boolean; message: string }> {
  if (!(await isRef(ref))) return { ok: false, message: "その写真は素材にありません。" };
  const n = await withActor({ kind: "user", userId }, async (c) =>
    (await c.query(`UPDATE core.listing_parts SET image = jsonb_set(image, '{photo}', to_jsonb($2::text)) WHERE id = $1`, [partId, ref])).rowCount,
  );
  return n === 1 ? { ok: true, message: ref ? "写真を選びました。" : "写真を外しました。" } : { ok: false, message: "その部品はありません。" };
}

/** ロゴ（light ＝ 白い画像に置く、dark ＝ 黒い画像に置く）。'' ＝ 既定のロゴ、'none' ＝ 入れない、ほかは素材の名前 */
export async function setLogo(userId: number, which: "light" | "dark", ref: string): Promise<{ ok: boolean; message: string }> {
  if (ref !== "none" && !(await isRef(ref))) return { ok: false, message: "その画像は素材にありません。" };
  await withActor({ kind: "user", userId }, async (c) => {
    await c.query(
      `UPDATE core.listing_settings SET image_shared = jsonb_set(CASE WHEN image_shared ? 'logo' THEN image_shared ELSE image_shared || '{"logo": {}}' END, ARRAY['logo', $1::text], to_jsonb($2::text)) WHERE id = 1`,
      [which, ref],
    );
  });
  return { ok: true, message: "ロゴを保存しました。" };
}

export async function getMediaPage(): Promise<{ materials: MaterialRow[]; logo: { light: string; dark: string } }> {
  const [materials, [s]] = await Promise.all([listMaterials(), query<{ logo: { light?: string; dark?: string } | null }>(`SELECT image_shared->'logo' AS logo FROM core.listing_settings WHERE id = 1`)]);
  return { materials, logo: { light: s?.logo?.light ?? "", dark: s?.logo?.dark ?? "" } };
}
