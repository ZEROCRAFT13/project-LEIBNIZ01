import "server-only";
import { isGtinLike, normalizeCode } from "@/lib/codes";
import { query, withActor } from "@/lib/db";
import { lastCosts, listCloses } from "@/lib/inventory";
import { MAX_UNIT_PRICE, OPEN_GOODS_STATUSES } from "@/lib/purchase-calc";
import { boxFor, refusal } from "@/lib/purchasing";

// 仕入れの記録がない部品を在庫に入れる（仕様書 F7。0094）。仕入れは作らないので、照合にも freee の登録候補にも出ない。

export const REASONS = { old_parts: "古い手持ちの部品", lost_record: "仕入れの記録が追えない" } as const;
type Reason = keyof typeof REASONS;
export type StockResult = { ok: true; message: string } | { ok: false; message: string; digitsHint?: boolean };

export type ModelHit = { id: number; maker: string; modelNo: string; name: string };
export type Lookup = { modelId: number | null; hits: ModelHit[]; jan: string | null; message: string | null };

/** 読んだバーコード（JAN・在庫のシリアル）か、型番・名前の一部から型番を探す */
export async function lookupModel(raw: string): Promise<Lookup> {
  const code = normalizeCode(raw).slice(0, 100);
  const none = { modelId: null, hits: [], jan: null };
  if (code === "") return { ...none, message: null };
  const [byJan] = await query<{ id: number }>(`SELECT id FROM core.part_models WHERE jan_code = $1 AND active`, [code]);
  if (byJan) return { ...none, modelId: byJan.id, message: null };
  const [item] = await query<{ name: string; status: string }>(
    `SELECT m.name, i.status FROM core.part_items i JOIN core.part_models m ON m.id = i.part_model_id WHERE upper(i.serial_no) = $1 LIMIT 1`,
    [code],
  );
  if (item) return { ...none, message: `${item.name}（${code}）は、もう登録されています${item.status === "in_stock" ? "（在庫にあります）" : "（在庫以外：組立・自社用・販売など）"}。` };
  if (isGtinLike(code)) return { ...none, jan: code, message: "この JAN は、まだどの型番にも登録がありません。型番か名前で探して選ぶと、この JAN を覚えます。" };
  const words = raw.normalize("NFKC").trim().toUpperCase().split(/\s+/).slice(0, 8);
  const hits = await query<ModelHit>(
    `SELECT id, maker, model_no AS "modelNo", name FROM core.part_models
      WHERE active AND (SELECT bool_and(strpos(upper(maker || ' ' || model_no || ' ' || name), w) > 0) FROM unnest($1::text[]) w)
      ORDER BY maker, model_no LIMIT 50`,
    [words],
  );
  return { ...none, hits, message: hits.length === 0 ? "見つかりません。言葉を短くして探すか、型番を追加してください。" : null };
}

export type OpenPurchase = { id: number; supplier: string; orderedOn: string; remaining: number };
export type StockModel = ModelHit & {
  serialRequired: boolean;
  keepBox: boolean;
  janCode: string | null;
  inStock: number;
  lastCost: number | null;
  /** まだ在庫に入れていない分がある仕入れ（評価では未着品に入っている） */
  open: OpenPurchase[];
};

export async function getStockModel(id: number): Promise<StockModel | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const [m] = await query<Omit<StockModel, "lastCost" | "open">>(
    `SELECT id, maker, model_no AS "modelNo", name, serial_required AS "serialRequired", keep_box AS "keepBox", jan_code AS "janCode",
            (SELECT count(*) FROM core.part_items i
              WHERE i.part_model_id = m.id AND i.status = 'in_stock' AND i.asset_class = 'parts_inventory')::int AS "inStock"
       FROM core.part_models m WHERE id = $1 AND active`,
    [id],
  );
  if (!m) return null;
  const open = await query<OpenPurchase>(
    `SELECT p.id, s.name AS supplier, p.ordered_on AS "orderedOn", sum(r.remaining)::int AS remaining
       FROM core.purchase_lines l
       JOIN core.purchases p ON p.id = l.purchase_id AND p.status = ANY($2)
       JOIN core.suppliers s ON s.id = p.supplier_id
       CROSS JOIN LATERAL (SELECT l.qty - l.closed_qty - count(i.id) AS remaining FROM core.part_items i WHERE i.purchase_line_id = l.id) r
      WHERE l.part_model_id = $1 AND r.remaining > 0
      GROUP BY p.id, s.name ORDER BY p.ordered_on, p.id`,
    [id, OPEN_GOODS_STATUSES],
  );
  return { ...m, open, lastCost: (await lastCosts(id)).get(id) ?? null };
}

/** 円の整数・数の文字を読む（「1,200」「１２００」も）。空や、そのほかの文字は null */
function parseCount(raw: unknown): number | null {
  const t = typeof raw === "string" ? raw.normalize("NFKC").replace(/[,\s]/g, "") : "";
  return /^\d{1,9}$/.test(t) ? Number(t) : null;
}

/** 「この月の末にはもうあった」と選べる月（締めた月の新しい3つ）。まだ締めていない月は、今入れれば締める額に入る */
export async function heldMonths(): Promise<string[]> {
  return (await listCloses(3)).map((c) => c.month);
}

/** 在庫に入れる。シリアルのある部品は1個ずつ、ない部品は数でまとめて */
export async function addManualStock(actorId: number, raw: Record<string, unknown>): Promise<StockResult> {
  const text = (k: string) => (typeof raw[k] === "string" ? (raw[k] as string) : "");
  const no = (message: string, digitsHint?: boolean): StockResult => ({ ok: false, message, digitsHint });
  const m = await getStockModel(Number(raw.modelId));
  if (!m) return no("型番を選び直してください。");
  const reason = text("reason");
  if (!Object.hasOwn(REASONS, reason)) return no("理由を選んでください。");
  const cost = parseCount(raw.cost);
  if (cost === null || cost > MAX_UNIT_PRICE) return no("1個の原価（税抜）を円の整数で入れてください。");
  const note = text("note").trim();
  if (note.length > 200) return no("メモは200文字までです。");
  if (m.open.length > 0 && raw.separate !== "on") return no("まだ在庫に入れていない仕入れがあります。届いた分ならその仕入れから入荷し、別の部品なら「別の部品です」に印を付けてください。");

  // まちがって前の月の額からもれないように、選べる月があるときは必ず選ばせる
  const months = await heldMonths();
  const held = text("held");
  if (months.length > 0 && held !== "none" && !months.includes(held)) return no("前の月の末に、もうあった部品かを選んでください。");

  const serial = m.serialRequired ? normalizeCode(text("serial")) : null;
  if (serial !== null) {
    if (serial === "" || serial.length > 60) return no("箱か本体のシリアルのバーコードを読んでください。");
    if (serial === m.janCode) return no("それは商品の JAN コードです。「S/N」「Serial」と書かれたバーコードを読んでください。");
    if (raw.digitsOnly !== "on" && isGtinLike(serial)) {
      return no("JAN コードの形をしています。「S/N」「Serial」と書かれたバーコードを読んでください。数字だけのシリアルなら、下の印を付けて読み直してください。", true);
    }
  }
  const qty = serial === null ? parseCount(raw.qty) : 1;
  if (qty === null || qty < 1 || qty > 999) return no("数を1〜999で入れてください。");
  const box = boxFor(m, text("box"));
  if (!box.ok) return box;
  const jan = normalizeCode(text("jan"));

  try {
    await withActor({ kind: "user", userId: actorId }, async (c) => {
      const e = await c.query<{ id: number }>(
        `INSERT INTO core.manual_stock_entries (part_model_id, qty, unit_cost, cost_source, reason, note, created_by, held_from_month)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
        [m.id, qty, cost, cost === m.lastCost ? "last_purchase" : "manual", reason as Reason, note || null, actorId, months.includes(held) ? held : null],
      );
      await c.query(
        `INSERT INTO core.part_items (part_model_id, manual_entry_id, serial_no, cost_excl_tax, box_kept, box_location)
         SELECT $1, $2, $3, $4, $5, $6 FROM generate_series(1, $7)`,
        [m.id, e.rows[0].id, serial, cost, box.box !== null, box.box, qty],
      );
      if (isGtinLike(jan)) {
        await c.query(
          `UPDATE core.part_models SET jan_code = $2 WHERE id = $1 AND jan_code IS NULL AND NOT EXISTS (SELECT 1 FROM core.part_models WHERE jan_code = $2)`,
          [m.id, jan],
        );
      }
    });
  } catch (error) {
    const message = refusal(error);
    if (message) return no(message);
    throw error;
  }
  return { ok: true, message: `${m.name}${serial ? `（${serial}）` : ""} を ${qty}個、1個 ${cost.toLocaleString("ja-JP")}円で在庫に入れました。` };
}

export type ManualEntry = {
  id: number;
  name: string;
  modelNo: string;
  serialNo: string | null;
  qty: number;
  unitCost: number;
  costSource: "last_purchase" | "manual";
  reason: Reason;
  note: string | null;
  createdAt: Date;
  createdBy: string;
  cancelled: boolean;
  heldFrom: string | null;
};

export async function listManualStock(limit = 100): Promise<ManualEntry[]> {
  return query<ManualEntry>(
    `SELECT e.id, m.name, m.model_no AS "modelNo", e.qty, e.unit_cost AS "unitCost", e.cost_source AS "costSource", e.reason, e.note,
            (SELECT i.serial_no FROM core.part_items i WHERE i.manual_entry_id = e.id AND i.serial_no IS NOT NULL LIMIT 1) AS "serialNo",
            e.created_at AS "createdAt", u.display_name AS "createdBy", e.cancelled_at IS NOT NULL AS cancelled, e.held_from_month AS "heldFrom"
       FROM core.manual_stock_entries e JOIN core.part_models m ON m.id = e.part_model_id JOIN core.users u ON u.id = e.created_by
      ORDER BY e.id DESC LIMIT $1`,
    [limit],
  );
}

class Used extends Error {}

/** 登録を取り消す（入れた部品が、全部そのまま在庫に残っているときだけ） */
export async function cancelManualStock(actorId: number, entryId: number): Promise<StockResult> {
  const used = { ok: false as const, message: "組立・自社用・販売などに使った部品があるので、取り消せません。" };
  if (!Number.isSafeInteger(entryId) || entryId <= 0) return { ok: false, message: "その登録はありません。" };
  try {
    return await withActor({ kind: "user", userId: actorId }, async (c): Promise<StockResult> => {
      const e = await c.query<{ qty: number }>(`SELECT qty FROM core.manual_stock_entries WHERE id = $1 AND cancelled_at IS NULL FOR UPDATE`, [entryId]);
      if (!e.rows[0]) return { ok: false, message: "その登録はないか、もう取り消してあります。" };
      const d = await c.query(
        `DELETE FROM core.part_items i WHERE manual_entry_id = $1 AND status = 'in_stock' AND asset_class = 'parts_inventory'
            AND NOT EXISTS (SELECT 1 FROM core.unit_parts up WHERE up.part_item_id = i.id)`,
        [entryId],
      );
      if (d.rowCount !== e.rows[0].qty) throw new Used();
      await c.query(`UPDATE core.manual_stock_entries SET cancelled_by = $2, cancelled_at = now() WHERE id = $1`, [entryId, actorId]);
      return { ok: true, message: `取り消しました（${e.rows[0].qty}個を在庫から外しました）。` };
    });
  } catch (error) {
    // 23503：ほかの記録（部品の販売・RMA など）が部品を指している
    if (error instanceof Used || (error as { code?: string }).code === "23503") return used;
    throw error;
  }
}
