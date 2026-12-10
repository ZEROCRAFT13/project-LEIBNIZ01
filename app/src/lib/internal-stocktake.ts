import "server-only";
import { DatabaseError, type PoolClient } from "pg";
import { query, withActor } from "@/lib/db";

// 自社用の部品の棚卸（年1回。0053）。部品のバーコード（シリアル、シリアルのない部品は JAN）を読むか、一覧で「あった」を押す。
// 締めると、使っている部品の数・見つかった数・見つからない数を残す。見つからない部品は自社用の画面で廃棄（紛失）にする。

type Result = { ok: true; message: string } | { ok: false; message: string };

/** 使っている自社用の部品（戻した・廃棄したものは除く） */
const ACTIVE = `p.returned_at IS NULL AND p.disposed_on IS NULL`;

export type Stocktake = {
  id: number;
  startedAt: Date;
  closedAt: Date | null;
  expected: number | null;
  found: number | null;
  missing: number | null;
};

export async function listStocktakes(): Promise<Stocktake[]> {
  return query<Stocktake>(
    `SELECT id, started_at AS "startedAt", closed_at AS "closedAt", expected, found, missing
       FROM core.internal_stocktakes ORDER BY id DESC LIMIT 20`,
  );
}

export async function startStocktake(actorId: number): Promise<Result> {
  try {
    await withActor({ kind: "user", userId: actorId }, (c) => c.query(`INSERT INTO core.internal_stocktakes (started_by) VALUES ($1)`, [actorId]));
  } catch (error) {
    if (error instanceof DatabaseError && error.code === "23505") return { ok: false, message: "もう棚卸を始めています。" };
    throw error;
  }
  return { ok: true, message: "棚卸を始めました。部品のバーコードを読んでください。" };
}

async function openStocktake(c: PoolClient): Promise<number | null> {
  const r = await c.query<{ id: number }>(`SELECT id FROM core.internal_stocktakes WHERE closed_at IS NULL FOR UPDATE`);
  return r.rows[0]?.id ?? null;
}

async function record(c: PoolClient, stocktakeId: number, partId: number, how: "scan" | "manual", actorId: number): Promise<boolean> {
  const r = await c.query(
    `INSERT INTO core.internal_stocktake_scans (stocktake_id, internal_part_id, how, scanned_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [stocktakeId, partId, how, actorId],
  );
  await c.query(`UPDATE core.internal_parts SET checked_at = now() WHERE id = $1`, [partId]);
  return r.rowCount === 1;
}

/** バーコードを読む。シリアルならその部品、JAN ならその型番でまだ読んでいない部品を1個 */
export async function scanStocktake(actorId: number, raw: unknown): Promise<Result> {
  const code = typeof raw === "string" ? raw.normalize("NFKC").trim().toUpperCase() : "";
  if (code === "" || code.length > 100) return { ok: false, message: "バーコードを読んでください。" };
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const st = await openStocktake(c);
    if (!st) return { ok: false, message: "棚卸を始めていません。" };
    const bySerial = await c.query<{ id: number; name: string }>(
      `SELECT p.id, pm.name FROM core.internal_parts p
         JOIN core.part_items i ON i.id = p.part_item_id JOIN core.part_models pm ON pm.id = i.part_model_id
        WHERE ${ACTIVE} AND upper(i.serial_no) = $1`,
      [code],
    );
    if (bySerial.rows.length === 1) {
      const p = bySerial.rows[0];
      return (await record(c, st, p.id, "scan", actorId))
        ? { ok: true, message: `${p.name}（${code}）がありました。` }
        : { ok: true, message: `${p.name}（${code}）は、もう読んでいます。` };
    }
    const byJan = await c.query<{ id: number; name: string }>(
      `SELECT p.id, pm.name FROM core.internal_parts p
         JOIN core.part_items i ON i.id = p.part_item_id JOIN core.part_models pm ON pm.id = i.part_model_id
        WHERE ${ACTIVE} AND pm.jan_code = $1 AND i.serial_no IS NULL
          AND NOT EXISTS (SELECT 1 FROM core.internal_stocktake_scans s WHERE s.stocktake_id = $2 AND s.internal_part_id = p.id)
        ORDER BY p.id LIMIT 1`,
      [code, st],
    );
    if (byJan.rows[0]) {
      await record(c, st, byJan.rows[0].id, "scan", actorId);
      return { ok: true, message: `${byJan.rows[0].name} が1個ありました。` };
    }
    const anyJan = await c.query(`SELECT 1 FROM core.part_models WHERE jan_code = $1`, [code]);
    if (anyJan.rowCount) return { ok: false, message: "その型番の自社用の部品は、もう全部読みました（数が多い？ 販売用の在庫かもしれません）。" };
    return { ok: false, message: `「${code}」は自社用の部品にありません（販売用の在庫か、払い出していない部品かもしれません）。` };
  });
}

/** バーコードのない部品などを、一覧で「あった」にする */
export async function checkStocktakePart(actorId: number, partId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const st = await openStocktake(c);
    if (!st) return { ok: false, message: "棚卸を始めていません。" };
    const p = await c.query(`SELECT 1 FROM core.internal_parts p WHERE id = $1 AND ${ACTIVE}`, [partId]);
    if (p.rowCount !== 1) return { ok: false, message: "その部品はありません。" };
    await record(c, st, partId, "manual", actorId);
    return { ok: true, message: "ありました、にしました。" };
  });
}

/** 締める。使っている部品の数・見つかった数・見つからない数を残す */
export async function closeStocktake(actorId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const st = await openStocktake(c);
    if (!st) return { ok: false, message: "棚卸を始めていません。" };
    const n = await c.query<{ expected: number; found: number }>(
      `SELECT count(*)::int AS expected,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM core.internal_stocktake_scans s WHERE s.stocktake_id = $1 AND s.internal_part_id = p.id))::int AS found
         FROM core.internal_parts p WHERE ${ACTIVE}`,
      [st],
    );
    const { expected, found } = n.rows[0];
    await c.query(
      `UPDATE core.internal_stocktakes SET closed_at = now(), closed_by = $2, expected = $3, found = $4, missing = $5 WHERE id = $1`,
      [st, actorId, expected, found, expected - found],
    );
    return {
      ok: true,
      message: expected === found ? `締めました。${expected}個すべてありました。` : `締めました。${expected}個のうち ${expected - found}個が見つかりません。`,
    };
  });
}

export type StocktakePart = {
  id: number;
  name: string;
  modelNo: string;
  serialNo: string | null;
  hasBarcode: boolean;
  where: string;
  scanned: boolean;
};

/**
 * 棚卸の対象（使っている自社用の部品）と、その棚卸で見つかったか。置き場所の順。
 * 締めた棚卸なら、締めたあとに払い出した部品は入れない
 */
export async function stocktakeParts(stocktakeId: number): Promise<StocktakePart[]> {
  return query<StocktakePart>(
    `SELECT p.id, pm.name, pm.model_no AS "modelNo", i.serial_no AS "serialNo",
            (i.serial_no IS NOT NULL OR pm.jan_code IS NOT NULL) AS "hasBarcode",
            coalesce(a.name, '予備：' || p.location) AS "where",
            EXISTS (SELECT 1 FROM core.internal_stocktake_scans s WHERE s.stocktake_id = $1 AND s.internal_part_id = p.id) AS scanned
       FROM core.internal_parts p
       JOIN core.part_items i ON i.id = p.part_item_id
       JOIN core.part_models pm ON pm.id = i.part_model_id
       LEFT JOIN core.internal_assets a ON a.id = p.asset_id
      WHERE ${ACTIVE}
        AND p.created_at <= coalesce((SELECT closed_at FROM core.internal_stocktakes WHERE id = $1), now())
      ORDER BY "where", pm.name, p.id`,
    [stocktakeId],
  );
}
