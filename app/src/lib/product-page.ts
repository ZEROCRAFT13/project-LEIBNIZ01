import "server-only";
import { isMgmtNo } from "@/lib/codes";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { extensionLabel } from "@/lib/warranty-calc";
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

/** 製品登録の案内。受付を始めていない・まだ出荷していない・登録済みなら null */
export type RegistrationView = { state: "none" | "pending" | "failed"; needsOrderNo: boolean; extension: string | null };
export type ProductDetail = { name: string; parts: PagePart[]; warranty: WarrantyView; registered: boolean; registration: RegistrationView | null };

/** 管理番号と製品シリアルの両方が合う個体。合わなければ null */
export async function productUnitId(rawMgmtNo: unknown, rawSerial: unknown): Promise<number | null> {
  const no = typeof rawMgmtNo === "string" ? rawMgmtNo.toUpperCase() : "";
  const serial = parseProductSerial(rawSerial);
  if (!isMgmtNo(no) || !serial) return null;
  const [u] = await query<{ id: number }>(`SELECT id FROM core.units WHERE mgmt_no = $1 AND product_serial = $2 AND asset_class = 'product'`, [no, serial]);
  return u?.id ?? null;
}

/** 管理番号と製品シリアルの両方が合うときだけ返す。どちらがちがうかは区別しない */
export async function productDetail(rawMgmtNo: unknown, rawSerial: unknown, today: string = todayJst()): Promise<ProductDetail | null> {
  const id = await productUnitId(rawMgmtNo, rawSerial);
  return id === null ? null : unitDetail(id, today);
}

/** 個体の中身。呼ぶ側で、製品シリアルが合うか、登録した本人かを確かめてから使う */
export async function unitDetail(id: number, today: string = todayJst()): Promise<ProductDetail | null> {
  const [u] = await query<{ id: number; name: string; end: string | null; via_fba: boolean; registered: boolean; registration: "pending" | "failed" | null; open: boolean; extension: string | null }>(
    `SELECT u.id, s.name, w.warranty_end AS "end",
            (u.ship_destination IS NOT DISTINCT FROM 'fba' OR coalesce(o.is_fba, false)) AS via_fba,
            coalesce(r.verification IN ('verified', 'not_required'), false) AS registered, r.verification AS registration,
            u.shipped_at IS NOT NULL AND EXISTS (SELECT 1 FROM core.settings
              WHERE key = 'registration_open_date' AND value #>> '{}' <= $2) AS open,
            core.warranty_extension_for(u.sku_id) AS extension
       FROM core.units u
       JOIN core.skus s ON s.id = u.sku_id
       JOIN core.v_unit_warranty w ON w.unit_id = u.id
       LEFT JOIN core.order_units ou ON ou.unit_id = u.id AND ou.unlinked_at IS NULL
       LEFT JOIN core.orders o ON o.id = ou.order_id
       LEFT JOIN core.product_registrations r ON r.unit_id = u.id
      WHERE u.id = $1`,
    [id, today],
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
  return {
    name: u.name,
    parts: groupParts(parts),
    warranty: warrantyView(u.end, u.via_fba, today),
    registered: u.registered,
    registration: u.open && !u.registered ? { state: u.registration ?? "none", needsOrderNo: u.via_fba, extension: extensionLabel(u.extension) } : null,
  };
}
