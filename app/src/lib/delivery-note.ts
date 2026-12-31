import "server-only";
import { normalizeSearch } from "@/lib/codes";
import { query } from "@/lib/db";

// FBA 用の納品書（仕様書 F13）。箱に入れてお客様に渡す紙に載せるものだけを返す。

export type FbaDeliveryNote = { mgmtNo: string; name: string };

/** ②の検品に合格した、FBA で売る機種の個体。自社出荷の注文に結びついた個体は、注文の画面から金額入りを刷るので null */
export async function getFbaDeliveryNote(rawMgmtNo: string): Promise<FbaDeliveryNote | null> {
  const [r] = await query<FbaDeliveryNote>(
    `SELECT u.mgmt_no AS "mgmtNo", s.name
       FROM core.units u
       JOIN core.skus s ON s.id = u.sku_id
      WHERE u.mgmt_no = $1 AND u.status <> 'assembling' AND s.amazon_fulfillment IN ('fba', 'both')
        AND EXISTS (SELECT 1 FROM core.inspections i WHERE i.unit_id = u.id AND i.stage = 'software' AND i.result = 'pass'
                       AND i.finished_at > coalesce(u.assembled_at, '-infinity'))
        AND NOT EXISTS (SELECT 1 FROM core.order_units ou WHERE ou.unit_id = u.id AND ou.unlinked_at IS NULL AND ou.link_method = 'shipping')`,
    [normalizeSearch(rawMgmtNo)],
  );
  return r ?? null;
}
