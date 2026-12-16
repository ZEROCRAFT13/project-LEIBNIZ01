import "server-only";
import { query, withActor } from "@/lib/db";
import { suggestPartModels } from "@/lib/listing/part-match-calc";

// 出品用の部品に、組立で使ってよい型番（部品マスタ）をひもづける（画面：/listing/parts/[id]）

export type PartForEdit = {
  id: number;
  name: string;
  categoryName: string;
  partCategory: string;
  estCost: number | null;
  /** 画像の写真（素材の名前） */
  photo: string;
  candidates: { id: number; maker: string; modelNo: string; name: string; linked: boolean; suggested: boolean }[];
};

export async function getListingPartForEdit(id: number): Promise<PartForEdit | null> {
  const [p] = await query<{ id: number; name: string; title_text: string; category_name: string; part_category: string; est_cost: string | null; photo: string | null }>(
    `SELECT p.id::int AS id, p.name, p.title_text, k.name AS category_name, k.part_category, p.est_cost, p.image->>'photo' AS photo
       FROM core.listing_parts p JOIN core.listing_categories k ON k.key = p.category_key WHERE p.id = $1`,
    [id],
  );
  if (!p) return null;
  const [models, linked] = await Promise.all([
    query<{ id: number; category: string; maker: string; modelNo: string; name: string }>(
      `SELECT id::int AS id, category, maker, model_no AS "modelNo", name FROM core.part_models WHERE category = $1 AND active ORDER BY maker, model_no`,
      [p.part_category],
    ),
    query<{ part_model_id: number }>(`SELECT part_model_id::int AS part_model_id FROM core.listing_part_models WHERE listing_part_id = $1`, [id]),
  ]);
  const has = new Set(linked.map((l) => l.part_model_id));
  const sug = new Set(suggestPartModels({ name: p.name, titleText: p.title_text }, p.part_category, models));
  return {
    id: p.id,
    name: p.name,
    categoryName: p.category_name,
    partCategory: p.part_category,
    estCost: p.est_cost === null ? null : Number(p.est_cost),
    photo: p.photo ?? "",
    candidates: models
      .map((m) => ({ id: m.id, maker: m.maker, modelNo: m.modelNo, name: m.name, linked: has.has(m.id), suggested: sug.has(m.id) }))
      .sort((a, b) => Number(b.linked) - Number(a.linked) || Number(b.suggested) - Number(a.suggested)),
  };
}

/** ひもづける型番をこの一覧にする（種類のちがう型番は DB が止める） */
export async function setListingPartModels(userId: number, id: number, modelIds: number[]): Promise<{ ok: boolean; message: string }> {
  const ids = [...new Set(modelIds)].filter((x) => Number.isSafeInteger(x) && x > 0).slice(0, 200);
  const [p] = await query<{ part_category: string }>(
    `SELECT k.part_category FROM core.listing_parts p JOIN core.listing_categories k ON k.key = p.category_key WHERE p.id = $1`,
    [id],
  );
  if (!p) return { ok: false, message: "その部品はありません。" };
  const ok = await query<{ id: number }>(`SELECT id::int AS id FROM core.part_models WHERE id = ANY($1::bigint[]) AND category = $2`, [ids, p.part_category]);
  if (ok.length !== ids.length) return { ok: false, message: "種類のちがう型番が入っています。" };
  await withActor({ kind: "user", userId }, async (c) => {
    await c.query(`DELETE FROM core.listing_part_models WHERE listing_part_id = $1 AND NOT (part_model_id = ANY($2::bigint[]))`, [id, ids]);
    for (const m of ids) await c.query(`INSERT INTO core.listing_part_models (listing_part_id, part_model_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [id, m]);
  });
  return { ok: true, message: `型番を ${ids.length} 件ひもづけました。機種の構成表に入れるには、出品台帳の「機種と構成表をそろえる」を押してください。` };
}
