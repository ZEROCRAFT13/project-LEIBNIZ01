import "server-only";
import { rivalsFor, type Rival, type RivalSet } from "@/lib/amazon-ads/focus-calc";
import { seriesKeysOfSkus } from "@/lib/amazon-ads/policy";
import { query, withActor } from "@/lib/db";

// 想定敵の登録（仕様書 F14）。登録・外すのは人だけ（DB でも止める）。狙うのは、下書きを代表が承認したとき

export async function listRivals(): Promise<Rival[]> {
  return query<Rival>(`SELECT id::int AS id, scope, stance, kind, value, label FROM core.ad_rivals WHERE active ORDER BY stance DESC, scope, kind, value`);
}

export async function addRival(userId: number, r: Omit<Rival, "id">): Promise<{ ok: boolean; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    if (r.kind === "asin") {
      const own = await c.query(`SELECT 1 FROM core.amazon_listings WHERE upper(asin) = $1`, [r.value]);
      if (own.rowCount) return { ok: false, message: `${r.value} は自社の出品です。` };
    }
    if (r.scope !== "all") {
      const s = await c.query(`SELECT 1 FROM core.listing_series WHERE 'series:' || id = $1`, [r.scope]);
      if (!s.rowCount) return { ok: false, message: "そのシリーズは見つかりません。画面を読み直してください。" };
    }
    const x = await c.query(
      `INSERT INTO core.ad_rivals (scope, stance, kind, value, label, updated_by) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [r.scope, r.stance, r.kind, r.value, r.label, userId],
    );
    return x.rowCount ? { ok: true, message: `「${r.label || r.value}」を登録しました。` } : { ok: false, message: "同じ相手がもう登録されています。変えるときは、外してから入れ直してください。" };
  });
}

export async function removeRival(userId: number, id: number): Promise<{ ok: boolean; message: string }> {
  return withActor({ kind: "user", userId }, async (c) => {
    const r = await c.query(`UPDATE core.ad_rivals SET active = false, updated_by = $2, updated_at = now() WHERE id = $1 AND active`, [id, userId]);
    return r.rowCount ? { ok: true, message: "外しました（もう配信中の広告は変わりません）。" } : { ok: false, message: "もう外れています。画面を読み直してください。" };
  });
}

/** 広告する機種（core.skus の id）に効く相手 */
export async function rivalsForSkus(skuIds: number[]): Promise<RivalSet> {
  const [rivals, keys] = await Promise.all([listRivals(), seriesKeysOfSkus()]);
  return rivalsFor(rivals, skuIds.map((id) => keys.get(id)).filter((k): k is string => !!k));
}
