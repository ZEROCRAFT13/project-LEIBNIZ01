-- =====================================================================
-- 保証を、お客様への発送日から数える（仕様書 F4）
--   ・自社から直送した個体：自社の出荷日（core.units.shipped_at）
--   ・FBA の個体：Amazon がお客様へ発送した日（core.fba_customer_shipments）。units.shipped_at は倉庫に送った日なので使わない
--     どの注文か分からない間と、発送の記録が取れていない間は、起算日・期限とも空（NULL）にする
--   ・同じ注文・同じ機種で発送が分かれ、どちらの個体か分からないときは、遅いほう（お客様に有利なほう）で数える
--   ・期限は「起算日 ＋ 基本の月数（units.warranty_months）＋ 製品登録で延びる長さ」
--   ・延びる長さは、登録したときの値を登録の行に残す。あとで設定を変えても、登録済みのお客様の保証は変わらない
-- =====================================================================
BEGIN;

-- 製品登録で延びる長さの標準（この環境のブランドの値）。'180 days' か '12 months' の形
INSERT INTO core.settings (key, value, description) VALUES
  ('warranty_extension', '"180 days"', '製品登録で延びる保証の長さ（"180 days" か "12 months" の形）');
-- 「登録で24か月」の決まりはなくなった（どこからも読んでいない）
DELETE FROM core.settings WHERE key = 'warranty_months_registered';

ALTER TABLE core.product_registrations ADD COLUMN warranty_extension text;
UPDATE core.product_registrations SET warranty_extension = '180 days';
ALTER TABLE core.product_registrations
  ALTER COLUMN warranty_extension SET NOT NULL,
  ADD CONSTRAINT product_registrations_warranty_extension_check CHECK (warranty_extension ~ '^[0-9]{1,4} (days|months)$');

-- 書かずに登録したら、そのときの標準を入れる
CREATE FUNCTION core.product_registrations_extension() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.warranty_extension IS NULL THEN
    SELECT value #>> '{}' INTO NEW.warranty_extension FROM core.settings WHERE key = 'warranty_extension';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_registrations_extension BEFORE INSERT ON core.product_registrations
  FOR EACH ROW EXECUTE FUNCTION core.product_registrations_extension();

CREATE OR REPLACE VIEW core.v_unit_warranty AS
SELECT u.id AS unit_id, u.mgmt_no, s.code AS sku_code, u.status,
       st.on_date AS warranty_start,
       (st.on_date + make_interval(months => u.warranty_months) + coalesce(ext.len::interval, interval '0'))::date AS warranty_end,
       u.warranty_months,
       (pr.id IS NOT NULL) AS registered,
       ext.len AS warranty_extension               -- 確認の済んだ登録で延びた長さ（延びていなければ NULL）
FROM core.units u
JOIN core.skus s ON s.id = u.sku_id
LEFT JOIN core.order_units ou ON ou.unit_id = u.id AND ou.unlinked_at IS NULL
LEFT JOIN core.orders o ON o.id = ou.order_id
LEFT JOIN core.product_registrations pr ON pr.unit_id = u.id
LEFT JOIN LATERAL (
  SELECT pr.warranty_extension AS len WHERE pr.verification IN ('verified', 'not_required')
) ext ON true
CROSS JOIN LATERAL (
  SELECT ((CASE
    WHEN o.is_fba THEN (
      SELECT max(f.shipped_at) FROM core.fba_customer_shipments f
      LEFT JOIN core.amazon_listings l ON l.seller_sku = f.seller_sku
      WHERE f.order_no = o.external_order_no AND (l.sku_id = u.sku_id OR l.id IS NULL))
    WHEN u.ship_destination = 'fba' THEN NULL
    ELSE u.shipped_at
  END) AT TIME ZONE 'Asia/Tokyo')::date AS on_date
) st;

COMMIT;
