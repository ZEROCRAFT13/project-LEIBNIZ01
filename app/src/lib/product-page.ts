import "server-only";
import { isMgmtNo } from "@/lib/codes";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { groupParts, parseProductSerial, warrantyView, type PagePart, type WarrantyView } from "@/lib/product-page-calc";

// お客様が本体のシールの QR から開くページ（仕様書 F4）。ログインなしで見せるものだけを、ここで選んで返す。
//   ・管理番号だけの人：機種名だけ
//   ・製品シリアルも合う人：機種名、部品の種類と型番、保証の期限と残り日数、登録済みかどうか
//   ・部品のシリアル・仕入れ・注文番号・組み立てた人・お客様のことは、返さない（SELECT にも書かない）

/** 管理番号だけで見せる機種名。番号がなければ null */
export async function productName(rawMgmtNo: string): Promise<string | null> {
  const no = rawMgmtNo.toUpperCase();
  if (!isMgmtNo(no)) return null;
  const [r] = await query<{ name: string }>(
    `SELECT s.name FROM core.units u JOIN core.skus s ON s.id = u.sku_id WHERE u.mgmt_no = $1 AND u.asset_class = 'product'`,
    [no],
  );
  return r?.name ?? null;
}

export type ProductDetail = { name: string; parts: PagePart[]; warranty: WarrantyView; registered: boolean };

/** 管理番号と製品シリアルの両方が合うときだけ返す。どちらがちがうかは区別しない */
export async function productDetail(rawMgmtNo: unknown, rawSerial: unknown, today: string = todayJst()): Promise<ProductDetail | null> {
  const no = typeof rawMgmtNo === "string" ? rawMgmtNo.toUpperCase() : "";
  const serial = parseProductSerial(rawSerial);
  if (!isMgmtNo(no) || !serial) return null;
  const [u] = await query<{ id: number; name: string; end: string | null; via_fba: boolean; registered: boolean }>(
    `SELECT u.id, s.name, w.warranty_end AS "end",
            (u.ship_destination IS NOT DISTINCT FROM 'fba' OR coalesce(o.is_fba, false)) AS via_fba,
            EXISTS (SELECT 1 FROM core.product_registrations r WHERE r.unit_id = u.id AND r.verification IN ('verified', 'not_required')) AS registered
       FROM core.units u
       JOIN core.skus s ON s.id = u.sku_id
       JOIN core.v_unit_warranty w ON w.unit_id = u.id
       LEFT JOIN core.order_units ou ON ou.unit_id = u.id AND ou.unlinked_at IS NULL
       LEFT JOIN core.orders o ON o.id = ou.order_id
      WHERE u.mgmt_no = $1 AND u.product_serial = $2 AND u.asset_class = 'product'`,
    [no, serial],
  );
  if (!u) return null;
  const parts = await query<Omit<PagePart, "qty">>(
    `SELECT pm.category, pm.maker, pm.name, pm.model_no AS "modelNo"
       FROM core.unit_parts up
       JOIN core.units u ON u.id = up.unit_id
       JOIN core.part_items p ON p.id = up.part_item_id
       JOIN core.part_models pm ON pm.id = p.part_model_id
       LEFT JOIN core.sku_slots ss ON ss.sku_id = u.sku_id AND ss.slot = up.slot
      WHERE up.unit_id = $1 AND up.removed_at IS NULL
      ORDER BY ss.sort_order NULLS LAST, up.installed_at, up.id`,
    [u.id],
  );
  return { name: u.name, parts: groupParts(parts), warranty: warrantyView(u.end, u.via_fba, today), registered: u.registered };
}
