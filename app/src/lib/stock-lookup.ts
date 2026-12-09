import "server-only";
import type { PoolClient } from "pg";

// 在庫の部品をバーコードで探す（部品の販売・自社用の払い出しで使う）。
//   シリアルならその部品。JAN ならシリアルのない型番だけで、古い在庫から1個。
//   見つけた部品は FOR UPDATE で押さえる（同じ部品を2つの操作で同時に使わない）。

export type StockItem = { id: number; name: string; modelNo: string };

export async function findStockItemByCode(c: PoolClient, raw: unknown): Promise<{ ok: true; item: StockItem } | { ok: false; message: string }> {
  const code = typeof raw === "string" ? raw.normalize("NFKC").trim().toUpperCase() : "";
  if (code === "" || code.length > 100) return { ok: false, message: "バーコードを読んでください。" };
  const bySerial = await c.query<StockItem & { status: string; asset_class: string }>(
    `SELECT p.id, pm.name, pm.model_no AS "modelNo", p.status, p.asset_class
       FROM core.part_items p JOIN core.part_models pm ON pm.id = p.part_model_id
      WHERE upper(p.serial_no) = $1 FOR UPDATE OF p`,
    [code],
  );
  if (bySerial.rows.length > 0) {
    const ok = bySerial.rows.filter((r) => r.status === "in_stock" && r.asset_class === "parts_inventory");
    if (ok.length > 1) return { ok: false, message: `シリアル ${code} の部品が2つ以上あります。` };
    if (ok.length === 0) return { ok: false, message: `${bySerial.rows[0].name}（${code}）は在庫にありません。` };
    return { ok: true, item: { id: ok[0].id, name: ok[0].name, modelNo: ok[0].modelNo } };
  }
  const model = await c.query<{ id: number; name: string; model_no: string; serial_required: boolean }>(
    `SELECT id, name, model_no, serial_required FROM core.part_models WHERE jan_code = $1`,
    [code],
  );
  const m = model.rows[0];
  if (!m) return { ok: false, message: `「${code}」の部品は見つかりません。` };
  if (m.serial_required) return { ok: false, message: `${m.name} はシリアル番号のバーコードを読んでください。` };
  const r = await c.query<{ id: number }>(
    `SELECT id FROM core.part_items WHERE part_model_id = $1 AND status = 'in_stock' AND asset_class = 'parts_inventory'
      ORDER BY received_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    [m.id],
  );
  if (!r.rows[0]) return { ok: false, message: `${m.name} の在庫がありません。` };
  return { ok: true, item: { id: r.rows[0].id, name: m.name, modelNo: m.model_no } };
}

/** 輸入の原価がまだ確定していない部品か（確定前の原価で値段・経費を固めないため） */
export async function isProvisionalCost(c: PoolClient, partItemId: number): Promise<boolean> {
  const r = await c.query<{ p: boolean }>(
    `SELECT coalesce(p.kind = 'import' AND p.cost_confirmed_at IS NULL, false) AS p
       FROM core.part_items i
       LEFT JOIN core.purchase_lines l ON l.id = i.purchase_line_id
       LEFT JOIN core.purchases p ON p.id = l.purchase_id
      WHERE i.id = $1`,
    [partItemId],
  );
  return r.rows[0]?.p ?? false;
}
