import "server-only";
import type { PoolClient } from "pg";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor } from "@/lib/db";
import { orRefusal } from "@/lib/db-refusal";
import { completeTask, findOpenTask } from "@/lib/tasks";
import { isDate } from "@/lib/purchase-calc";
import { findStockItemByCode, isProvisionalCost } from "@/lib/stock-lookup";

// 自社用の部品の払い出しと、自社の機器（仕様書 F7「社内利用」）。部品の状態は DB の trigger（0044）で合わせる。
// 払い出し：在庫の部品を、機器に付けるか置き場所つきの予備にする。用途は必ず入れる。原価はそのときの値で固める。
// 管理会計では、払い出した月に経費（区分を選ぶ。既定は消耗品費）として数える（expenses.ts の expenseItems）。

type Result = { ok: true; message: string } | { ok: false; message: string };

const text = (raw: unknown, max: number) => (typeof raw === "string" ? raw.normalize("NFKC").trim().slice(0, max + 1) : "");

// ---------- 機器 ----------

export type InternalAsset = {
  id: number;
  name: string;
  purpose: string;
  location: string;
  retired: boolean;
  parts: number;
  cost: number;
};

export async function listInternalAssets(): Promise<InternalAsset[]> {
  return query<InternalAsset>(
    `SELECT a.id, a.name, a.purpose, a.location, a.retired_at IS NOT NULL AS retired,
            count(p.id)::int AS parts, coalesce(sum(p.cost), 0)::bigint AS cost
       FROM core.internal_assets a
       LEFT JOIN core.internal_parts p ON p.asset_id = a.id AND p.returned_at IS NULL AND p.disposed_on IS NULL
      GROUP BY a.id ORDER BY a.retired_at IS NOT NULL, a.name`,
  );
}

export async function createInternalAsset(actorId: number, input: { name: unknown; purpose: unknown; location: unknown }): Promise<Result> {
  const name = text(input.name, 60);
  const purpose = text(input.purpose, 200);
  const location = text(input.location, 60);
  if (name.length < 1 || name.length > 60) return { ok: false, message: "機器の名前を1〜60文字で入れてください。" };
  if (purpose.length < 1 || purpose.length > 200) return { ok: false, message: "用途を入れてください（200文字まで）。" };
  if (location.length < 1 || location.length > 60) return { ok: false, message: "置き場所を入れてください（60文字まで）。" };
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query(
      `INSERT INTO core.internal_assets (name, purpose, location, created_by) VALUES ($1, $2, $3, $4) ON CONFLICT (name) DO NOTHING`,
      [name, purpose, location, actorId],
    );
    if (r.rowCount !== 1) return { ok: false, message: `「${name}」はもうあります。` };
    return { ok: true, message: `機器「${name}」を足しました。` };
  });
}

/** 機器を引退にする（部品が付いていたらできない。DB でも止める） */
export async function retireInternalAsset(actorId: number, id: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const n = await c.query(
      `SELECT 1 FROM core.internal_parts WHERE asset_id = $1 AND returned_at IS NULL AND disposed_on IS NULL LIMIT 1`,
      [id],
    );
    if (n.rowCount) return { ok: false, message: "部品が付いている機器は引退にできません。先に部品を予備にするか廃棄してください。" };
    const r = await c.query(`UPDATE core.internal_assets SET retired_at = now() WHERE id = $1 AND retired_at IS NULL`, [id]);
    if (r.rowCount !== 1) return { ok: false, message: "その機器はありません（もう引退かもしれません）。" };
    return { ok: true, message: "引退にしました。" };
  });
}

// ---------- 払い出し ----------

async function activeAsset(c: PoolClient, assetId: number): Promise<boolean> {
  const r = await c.query(`SELECT 1 FROM core.internal_assets WHERE id = $1 AND retired_at IS NULL`, [assetId]);
  return r.rowCount === 1;
}

/** 行き先：機器（assetId）か、予備（置き場所） */
function parseDestination(raw: { assetId: unknown; location: unknown }): { ok: true; assetId: number | null; location: string | null } | { ok: false; message: string } {
  const a = typeof raw.assetId === "string" ? raw.assetId : "";
  if (a !== "" && a !== "spare") {
    const id = Number(a);
    if (!Number.isSafeInteger(id) || id <= 0) return { ok: false, message: "機器を選んでください。" };
    return { ok: true, assetId: id, location: null };
  }
  const location = text(raw.location, 60);
  if (location.length < 1 || location.length > 60) return { ok: false, message: "予備にするときは置き場所を入れてください（60文字まで）。" };
  return { ok: true, assetId: null, location };
}

/** 在庫の部品を自社用に払い出す */
export async function issueInternalPart(
  actorId: number,
  input: { code: unknown; purpose: unknown; assetId: unknown; location: unknown; categoryId: unknown; issuedOn: unknown },
  today: string,
): Promise<Result> {
  const purpose = text(input.purpose, 200);
  if (purpose.length < 1 || purpose.length > 200) return { ok: false, message: "用途を入れてください（200文字まで）。あとで何の部品か分からなくならないように。" };
  const issuedOn = typeof input.issuedOn === "string" ? input.issuedOn : "";
  if (!isDate(issuedOn) || issuedOn > today) return { ok: false, message: "日付を正しく入れてください（今日より先の日は入れられません）。" };
  const dest = parseDestination(input);
  if (!dest.ok) return dest;
  const categoryId = Number(input.categoryId);
  return orRefusal(withActor({ kind: "user", userId: actorId }, async (c) => {
    const cat = await c.query(`SELECT 1 FROM core.expense_categories WHERE id = $1 AND active`, [categoryId]);
    if (cat.rowCount !== 1) return { ok: false, message: "経費の区分を選んでください。" };
    if (dest.assetId !== null && !(await activeAsset(c, dest.assetId))) return { ok: false, message: "その機器はありません（引退した機器には付けられません）。" };
    const found = await findStockItemByCode(c, input.code);
    if (!found.ok) return found;
    if (await isProvisionalCost(c, found.item.id)) {
      return { ok: false, message: `${found.item.name} は輸入の原価がまだ確定していません。輸入の買い付けで「原価を確定」してから払い出してください。` };
    }
    const cost = await c.query<{ cost: number }>(`SELECT cost_excl_tax + alloc_cost AS cost FROM core.part_items WHERE id = $1`, [found.item.id]);
    await c.query(
      `INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, asset_id, location, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [found.item.id, issuedOn, cost.rows[0].cost, purpose, categoryId, dest.assetId, dest.location, actorId],
    );
    return { ok: true, message: `${found.item.name} を自社用に払い出しました（原価 ${cost.rows[0].cost.toLocaleString("ja-JP")}円）。` };
  }));
}

// ---------- 仕入れの明細の「自社用」の印（入荷と同時に払い出す） ----------

/** 仕入れの明細に「自社用」の印を付ける（付け直しもできる）。入荷した分はそのとき払い出す */
export async function markLineInternal(
  actorId: number,
  lineId: number,
  input: { purpose: unknown; assetId: unknown; location: unknown; categoryId: unknown },
): Promise<Result> {
  const purpose = text(input.purpose, 200);
  if (purpose.length < 1 || purpose.length > 200) return { ok: false, message: "用途を入れてください（200文字まで）。" };
  const dest = parseDestination(input);
  if (!dest.ok) return dest;
  const categoryId = Number(input.categoryId);
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const line = await c.query<{ part_model_id: number | null; status: string }>(
      `SELECT l.part_model_id, p.status FROM core.purchase_lines l JOIN core.purchases p ON p.id = l.purchase_id WHERE l.id = $1`,
      [lineId],
    );
    if (!line.rows[0] || line.rows[0].part_model_id === null) return { ok: false, message: "部品の明細にだけ印を付けられます。" };
    if (line.rows[0].status === "cancelled") return { ok: false, message: "取り消した仕入れです。" };
    const cat = await c.query(`SELECT 1 FROM core.expense_categories WHERE id = $1 AND active`, [categoryId]);
    if (cat.rowCount !== 1) return { ok: false, message: "経費の区分を選んでください。" };
    if (dest.assetId !== null && !(await activeAsset(c, dest.assetId))) return { ok: false, message: "その機器はありません（引退した機器には付けられません）。" };
    await c.query(
      `INSERT INTO core.purchase_line_internal (purchase_line_id, purpose, expense_category_id, asset_id, location, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (purchase_line_id) DO UPDATE SET purpose = $2, expense_category_id = $3, asset_id = $4, location = $5`,
      [lineId, purpose, categoryId, dest.assetId, dest.location, actorId],
    );
    return { ok: true, message: "自社用の印を付けました。入荷すると、そのまま払い出します。" };
  });
}

/** 「自社用」の印を外す（これから入荷する分は、ふつうの在庫になる） */
export async function unmarkLineInternal(actorId: number, lineId: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query(`DELETE FROM core.purchase_line_internal WHERE purchase_line_id = $1`, [lineId]);
    if (r.rowCount !== 1) return { ok: false, message: "印は付いていません。" };
    return { ok: true, message: "自社用の印を外しました（これから入荷する分は在庫になります）。" };
  });
}

/**
 * 入荷した部品が「自社用」の明細のものなら、そのまま払い出す（入荷と同じトランザクションの中で）。
 * 払い出したら、画面に出す文を返す。原価が確定していない輸入の部品・引退した機器は払い出さず、理由を返す
 */
export async function issueReceivedIfInternal(c: PoolClient, actorId: number, lineId: number, itemIds: number[], today: string): Promise<string | null> {
  const mark = (
    await c.query<{ purpose: string; expense_category_id: number; asset_id: number | null; location: string | null }>(
      `SELECT purpose, expense_category_id, asset_id, location FROM core.purchase_line_internal WHERE purchase_line_id = $1`,
      [lineId],
    )
  ).rows[0];
  if (!mark || itemIds.length === 0) return null;
  if (mark.asset_id !== null && !(await activeAsset(c, mark.asset_id))) {
    return "自社用の印の機器が引退しているので、在庫に置きました。自社用の画面から払い出してください。";
  }
  if (await isProvisionalCost(c, itemIds[0])) {
    return "自社用ですが、輸入の原価がまだ確定していないので在庫に置きました。原価を確定してから自社用の画面で払い出してください。";
  }
  // 注文のために確保した数まで減ってしまうときは、入荷を止めずに在庫に置く
  const [free] = (
    await c.query<{ short: boolean }>(
      `SELECT (SELECT count(*) FROM core.part_items x WHERE x.part_model_id = p.part_model_id AND x.status = 'in_stock' AND x.asset_class = 'parts_inventory')
              - (SELECT coalesce(sum(h.qty), 0) FROM core.v_part_holds h WHERE h.part_model_id = p.part_model_id) < $2 AS short
         FROM core.part_items p WHERE p.id = $1`,
      [itemIds[0], itemIds.length],
    )
  ).rows;
  if (free?.short) return "自社用ですが、注文のために確保した部品が足りないので在庫に置きました。";
  for (const id of itemIds) {
    await c.query(
      `INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, asset_id, location, created_by)
       SELECT id, $2, cost_excl_tax + alloc_cost, $3, $4, $5, $6, $7 FROM core.part_items WHERE id = $1`,
      [id, today, mark.purpose, mark.expense_category_id, mark.asset_id, mark.location, actorId],
    );
  }
  return `自社用なので、そのまま払い出しました（${mark.purpose}）。`;
}

export type LineInternalMark = { purpose: string; category: string; asset: string | null; location: string | null };

/** 仕入れの明細ごとの「自社用」の印 */
export async function lineInternalMarks(lineIds: number[]): Promise<Map<number, LineInternalMark>> {
  if (lineIds.length === 0) return new Map();
  const rows = await query<LineInternalMark & { lineId: number }>(
    `SELECT m.purchase_line_id AS "lineId", m.purpose, k.name AS category, a.name AS asset, m.location
       FROM core.purchase_line_internal m
       JOIN core.expense_categories k ON k.id = m.expense_category_id
       LEFT JOIN core.internal_assets a ON a.id = m.asset_id
      WHERE m.purchase_line_id = ANY($1::bigint[])`,
    [lineIds],
  );
  return new Map(rows.map(({ lineId, ...m }) => [lineId, m]));
}

// ---------- 予備のまま長く動いていない部品 ----------

/** 予備のまま、最後に動かした・見直した日からこの日数たったら知らせる */
export const SPARE_STALE_DAYS = 180;
const STALE_TODO = "internal:stale-spares";

/** 予備のまま長く動いていない部品があれば ToDo（代表）で知らせ、なくなれば閉じる。毎日1回呼ぶ */
export async function checkStaleSpares(): Promise<{ stale: number }> {
  return withActor({ kind: "system" }, async (c) => {
    const r = await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM core.internal_parts
        WHERE asset_id IS NULL AND returned_at IS NULL AND disposed_on IS NULL
          AND greatest(moved_at, coalesce(reviewed_at, moved_at)) < now() - make_interval(days => $1)`,
      [SPARE_STALE_DAYS],
    );
    const n = r.rows[0].n;
    if (n > 0) {
      await notifyOnce(
        c,
        STALE_TODO,
        "予備のまま長く使っていない自社用の部品があります",
        `予備のまま${SPARE_STALE_DAYS}日以上動いていない部品があります（${n}個）。使うなら機器に付け、要らなければ在庫に戻すか売る・捨てる、` +
          "まだ持っておくなら部品の画面で「まだ予備として持つ」を押してください：/internal",
        "ceo",
      );
    } else {
      const t = await findOpenTask(c, "system", STALE_TODO);
      if (t) await completeTask(c, { kind: "system" }, t.id, null, { auto: true });
    }
    return { stale: n };
  });
}

/** 予備の部品を見直した（まだ予備として持つ）。また決めた日数のあいだは知らせない */
export async function reviewInternalPart(actorId: number, id: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query(
      `UPDATE core.internal_parts SET reviewed_at = now() WHERE id = $1 AND asset_id IS NULL AND returned_at IS NULL AND disposed_on IS NULL`,
      [id],
    );
    if (r.rowCount !== 1) return { ok: false, message: "その予備の部品はありません。" };
    return { ok: true, message: `まだ予備として持つ、にしました（${SPARE_STALE_DAYS}日たったらまた知らせます）。` };
  });
}

export type InternalPartRow = {
  id: number;
  name: string;
  modelNo: string;
  serialNo: string | null;
  issuedOn: string;
  cost: number;
  purpose: string;
  category: string;
  assetId: number | null;
  asset: string | null;
  location: string | null;
  condition: "ok" | "broken";
  movedAt: Date;
  checkedAt: Date | null;
  /** 最後に動かした・見直した日からの日数 */
  idleDays: number;
};

/** 使っている自社用の部品（戻した・廃棄したものは除く）。assetId を渡すとその機器の部品、"spare" で予備だけ */
export async function listInternalParts(filter: number | "spare" | null = null): Promise<InternalPartRow[]> {
  return query<InternalPartRow>(
    `SELECT p.id, pm.name, pm.model_no AS "modelNo", i.serial_no AS "serialNo", p.issued_on AS "issuedOn", p.cost, p.purpose,
            k.name AS category, p.asset_id AS "assetId", a.name AS asset, p.location, p.condition,
            p.moved_at AS "movedAt", p.checked_at AS "checkedAt",
            ((now() AT TIME ZONE 'Asia/Tokyo')::date - (greatest(p.moved_at, coalesce(p.reviewed_at, p.moved_at)) AT TIME ZONE 'Asia/Tokyo')::date)::int AS "idleDays"
       FROM core.internal_parts p
       JOIN core.part_items i ON i.id = p.part_item_id
       JOIN core.part_models pm ON pm.id = i.part_model_id
       JOIN core.expense_categories k ON k.id = p.expense_category_id
       LEFT JOIN core.internal_assets a ON a.id = p.asset_id
      WHERE p.returned_at IS NULL AND p.disposed_on IS NULL
        AND ($1::text IS NULL OR ($1 = 'spare' AND p.asset_id IS NULL) OR p.asset_id::text = $1)
      ORDER BY a.name NULLS LAST, pm.name, p.id`,
    [filter === null ? null : String(filter)],
  );
}

async function lockActive(c: PoolClient, id: number): Promise<{ assetId: number | null } | null> {
  const r = await c.query<{ asset_id: number | null }>(
    `SELECT asset_id FROM core.internal_parts WHERE id = $1 AND returned_at IS NULL AND disposed_on IS NULL FOR UPDATE`,
    [id],
  );
  return r.rows[0] ? { assetId: r.rows[0].asset_id } : null;
}

/** 付け替える：別の機器へ、または予備（置き場所）へ */
export async function moveInternalPart(actorId: number, id: number, raw: { assetId: unknown; location: unknown }): Promise<Result> {
  const dest = parseDestination(raw);
  if (!dest.ok) return dest;
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (!(await lockActive(c, id))) return { ok: false, message: "その部品はありません（戻したか廃棄したかもしれません）。" };
    if (dest.assetId !== null && !(await activeAsset(c, dest.assetId))) return { ok: false, message: "その機器はありません。" };
    await c.query(`UPDATE core.internal_parts SET asset_id = $2, location = $3, moved_at = now() WHERE id = $1`, [id, dest.assetId, dest.location]);
    return { ok: true, message: dest.assetId ? "機器に付けました。" : `予備（${dest.location}）にしました。` };
  });
}

export async function setInternalPartCondition(actorId: number, id: number, condition: "ok" | "broken"): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (!(await lockActive(c, id))) return { ok: false, message: "その部品はありません。" };
    await c.query(`UPDATE core.internal_parts SET condition = $2 WHERE id = $1`, [id, condition]);
    return { ok: true, message: condition === "broken" ? "故障にしました。" : "使える状態に戻しました。" };
  });
}

/** 廃棄・売却（理由を残す） */
export async function disposeInternalPart(
  actorId: number,
  id: number,
  raw: { kind: unknown; reason: unknown; disposedOn: unknown },
  today: string,
): Promise<Result> {
  const kind = raw.kind === "scrapped" || raw.kind === "sold" ? raw.kind : null;
  if (!kind) return { ok: false, message: "廃棄か売却かを選んでください。" };
  const reason = text(raw.reason, 200);
  if (reason.length < 1 || reason.length > 200) return { ok: false, message: "理由を入れてください（200文字まで）。" };
  const disposedOn = typeof raw.disposedOn === "string" ? raw.disposedOn : "";
  if (!isDate(disposedOn) || disposedOn > today) return { ok: false, message: "日付を正しく入れてください。" };
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (!(await lockActive(c, id))) return { ok: false, message: "その部品はありません。" };
    await c.query(
      `UPDATE core.internal_parts SET disposed_on = $2, disposal_kind = $3, disposal_reason = $4 WHERE id = $1`,
      [id, disposedOn, kind, reason],
    );
    return { ok: true, message: kind === "scrapped" ? "廃棄しました。" : "売却にしました。" };
  });
}

/** まちがえて払い出したので、販売用の在庫に戻す（経費からも外れる） */
export async function returnInternalPart(actorId: number, id: number): Promise<Result> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    if (!(await lockActive(c, id))) return { ok: false, message: "その部品はありません。" };
    await c.query(`UPDATE core.internal_parts SET returned_at = now() WHERE id = $1`, [id]);
    return { ok: true, message: "販売用の在庫に戻しました（経費からも外れます）。" };
  });
}

export type InternalPartDetail = InternalPartRow & {
  disposedOn: string | null;
  disposalKind: "scrapped" | "sold" | null;
  disposalReason: string | null;
  returnedAt: Date | null;
};

export async function getInternalPart(id: number): Promise<InternalPartDetail | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [r] = await query<InternalPartDetail>(
    `SELECT p.id, pm.name, pm.model_no AS "modelNo", i.serial_no AS "serialNo", p.issued_on AS "issuedOn", p.cost, p.purpose,
            k.name AS category, p.asset_id AS "assetId", a.name AS asset, p.location, p.condition,
            p.moved_at AS "movedAt", p.checked_at AS "checkedAt", p.disposed_on AS "disposedOn", p.disposal_kind AS "disposalKind",
            p.disposal_reason AS "disposalReason", p.returned_at AS "returnedAt",
            ((now() AT TIME ZONE 'Asia/Tokyo')::date - (greatest(p.moved_at, coalesce(p.reviewed_at, p.moved_at)) AT TIME ZONE 'Asia/Tokyo')::date)::int AS "idleDays"
       FROM core.internal_parts p
       JOIN core.part_items i ON i.id = p.part_item_id
       JOIN core.part_models pm ON pm.id = i.part_model_id
       JOIN core.expense_categories k ON k.id = p.expense_category_id
       LEFT JOIN core.internal_assets a ON a.id = p.asset_id
      WHERE p.id = $1`,
    [id],
  );
  return r ?? null;
}
