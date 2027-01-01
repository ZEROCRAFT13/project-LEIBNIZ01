/**
 * 広告の判断に使う「売れる在庫」を数える SQL の式（core.skus の別名が k の問い合わせの中で使う）。在庫切れで止める案と、シリーズの割合の案で同じものを使う。
 *   FBA の販売可能（最新）＋ 自社出荷の分
 *   自社出荷の分：注文を受けてから組む機種は完成品がいつも0台なので、Amazon の出品の数（最新の出品詳細レポート）で数える。
 *     ・出品が販売中でない・なくなった → 0
 *     ・レポートにまだない・数が読めない → 出荷待ちの個体（FBA の納品と、ほかの注文に使うものは除く）
 */
export const SELLABLE_SQL = `(
  coalesce((SELECT s.fulfillable FROM core.fba_inventory_snapshots s WHERE s.sku_id = k.id ORDER BY s.captured_at DESC LIMIT 1), 0)
  + CASE WHEN k.amazon_fulfillment IN ('fbm', 'both') THEN coalesce(
      (SELECT CASE WHEN r.gone_at IS NOT NULL OR lower(btrim(r.status)) NOT IN ('active', '出品中', 'アクティブ', '販売中') THEN 0 ELSE r.quantity END
         FROM core.amazon_listings fl JOIN core.amazon_report_listings r ON r.seller_sku = fl.seller_sku
        WHERE fl.sku_id = k.id AND fl.fulfillment = 'fbm' AND fl.active),
      (SELECT count(*) FROM core.units u
        WHERE u.sku_id = k.id AND u.status = 'ready'
          AND NOT EXISTS (SELECT 1 FROM core.fba_shipment_units su JOIN core.fba_shipments f ON f.id = su.shipment_id
                           WHERE su.unit_id = u.id AND f.status <> 'cancelled')
          AND NOT EXISTS (SELECT 1 FROM core.order_units ou WHERE ou.unit_id = u.id AND ou.unlinked_at IS NULL)))
    ELSE 0 END)::int`;
