-- =====================================================================
-- 仕入れの状態を2つの軸で持つ（仕様書 F3）
--   ・モノ：到着待ち(ordered) → 輸送中(in_transit) → 到着済み(arrived) → 一部在庫反映(partially_received)
--           → 在庫反映済み(received)。取り消し(cancelled) はそのまま
--     到着済み＝送り状のバーコードを読んだ荷物がある、または「届いた」を押した（purchases.arrived_at）
--   ・支払い：未払い（paid_on が空）→ 支払い済み（paid_on に日付）
--     paid_source：at_order（カード・現金など、注文と同時に払った）／manual（人が付けた）
--     ／statement（口座・カードの明細と照合した。仕様書 F8、これから作る）
-- =====================================================================

BEGIN;

ALTER TABLE core.purchases DROP CONSTRAINT purchases_status_check;
ALTER TABLE core.purchases ADD CONSTRAINT purchases_status_check
  CHECK (status IN ('ordered','in_transit','arrived','partially_received','received','cancelled'));

ALTER TABLE core.purchases
  ADD COLUMN arrived_at  timestamptz,
  ADD COLUMN paid_on     date,
  ADD COLUMN paid_source text CHECK (paid_source IN ('at_order','manual','statement')),
  ADD CONSTRAINT purchases_paid_pair CHECK ((paid_on IS NULL) = (paid_source IS NULL));

-- 仕入れの状態を決め直す（0006 の決め方に「到着済み」を足したもの）
CREATE OR REPLACE FUNCTION core.refresh_purchase_status(p_purchase_id bigint) RETURNS void
LANGUAGE sql AS $$
  UPDATE core.purchases p
     SET status = s.status
    FROM (SELECT CASE
                   WHEN count(*) > 0 AND bool_and(coalesce(r.n, 0) >= l.qty) THEN 'received'
                   WHEN coalesce(sum(r.n), 0) > 0                           THEN 'partially_received'
                   WHEN EXISTS (SELECT 1 FROM core.purchases pa
                                 WHERE pa.id = p_purchase_id AND pa.arrived_at IS NOT NULL)
                     OR EXISTS (SELECT 1 FROM core.purchase_shipments sh
                                 WHERE sh.purchase_id = p_purchase_id AND sh.delivered_at IS NOT NULL) THEN 'arrived'
                   WHEN EXISTS (SELECT 1 FROM core.purchase_shipments sh
                                 WHERE sh.purchase_id = p_purchase_id)        THEN 'in_transit'
                   ELSE 'ordered'
                 END AS status
            FROM core.purchase_lines l
            LEFT JOIN (SELECT purchase_line_id, count(*) AS n
                         FROM core.part_items GROUP BY purchase_line_id) r ON r.purchase_line_id = l.id
           WHERE l.purchase_id = p_purchase_id AND l.part_model_id IS NOT NULL) s
   WHERE p.id = p_purchase_id AND p.status <> 'cancelled' AND p.status <> s.status
$$;

-- 荷物が届いた（届いたを取り消した）ときも決め直す
DROP TRIGGER purchase_shipments_refresh_purchase ON core.purchase_shipments;
CREATE TRIGGER purchase_shipments_refresh_purchase AFTER INSERT OR DELETE OR UPDATE OF purchase_id, delivered_at
  ON core.purchase_shipments FOR EACH ROW EXECUTE FUNCTION core.purchase_shipments_refresh_purchase();

-- 「届いた」を押したときも決め直す（状態だけを変える更新では動かない）
CREATE FUNCTION core.purchases_refresh_on_arrival() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM core.refresh_purchase_status(NEW.id);
  RETURN NULL;
END $$;
CREATE TRIGGER purchases_refresh_on_arrival AFTER UPDATE OF arrived_at ON core.purchases
  FOR EACH ROW WHEN (NEW.arrived_at IS DISTINCT FROM OLD.arrived_at)
  EXECUTE FUNCTION core.purchases_refresh_on_arrival();

-- すでにある仕入れ：カード・現金・その他は注文の日に支払い済み、振込・代引きは未払い。状態を決め直す
UPDATE core.purchases SET paid_on = ordered_on, paid_source = 'at_order'
 WHERE payment_method IN ('card','cash','other') AND paid_on IS NULL;
SELECT core.refresh_purchase_status(id) FROM core.purchases WHERE status <> 'cancelled';

COMMIT;
