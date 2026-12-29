-- =====================================================================
-- 製品登録で延びる保証の長さを、シリーズごとに変えられるようにする（仕様書 F4）
--   ・シリーズの値が空なら、環境の標準（設定 warranty_extension）を使う
--   ・登録したときに決まる。あとで変えても、登録済みの分は変わらない（0099）
-- =====================================================================
BEGIN;

ALTER TABLE core.listing_series
  ADD COLUMN warranty_extension text CHECK (warranty_extension ~ '^[0-9]{1,4} (days|months)$');

-- いま登録したら延びる長さ。どのシリーズにも入っていない機種は、標準
CREATE FUNCTION core.warranty_extension_for(p_sku_id bigint) RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT s.warranty_extension FROM core.listing_children c JOIN core.listing_series s ON s.id = c.series_id WHERE c.sku_id = p_sku_id),
    (SELECT value #>> '{}' FROM core.settings WHERE key = 'warranty_extension'))
$$;

CREATE OR REPLACE FUNCTION core.product_registrations_extension() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.warranty_extension IS NULL THEN
    SELECT core.warranty_extension_for(u.sku_id) INTO NEW.warranty_extension FROM core.units u WHERE u.id = NEW.unit_id;
  END IF;
  RETURN NEW;
END $$;

GRANT EXECUTE ON FUNCTION core.warranty_extension_for(bigint) TO zb_app, zb_pii;

COMMIT;
