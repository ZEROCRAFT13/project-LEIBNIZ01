-- =====================================================================
-- 0122_seller_sku_any_text.sql
-- Amazon の出品のセラー SKU に、間の空白と日本語を許す（今までは半角・空白なしだけで、ほかは読み込まずに捨てていた）
--   ・Amazon では使えるので、そういう SKU の出品が機種にひもづけられず、広告も在庫も扱えなかった
--   ・前後の空白・改行・タブなどは許さない。40文字まで。app/src/lib/amazon/seller-sku.ts と同じ決まり
-- =====================================================================
BEGIN;

ALTER TABLE core.amazon_listings DROP CONSTRAINT amazon_listings_seller_sku_check;
ALTER TABLE core.amazon_listings ADD CONSTRAINT amazon_listings_seller_sku_check
  CHECK (char_length(seller_sku) BETWEEN 1 AND 40 AND seller_sku = btrim(seller_sku) AND seller_sku !~ '[[:cntrl:]]');

ALTER TABLE core.amazon_report_listings DROP CONSTRAINT amazon_report_listings_seller_sku_check;
ALTER TABLE core.amazon_report_listings ADD CONSTRAINT amazon_report_listings_seller_sku_check
  CHECK (char_length(seller_sku) BETWEEN 1 AND 40 AND seller_sku = btrim(seller_sku) AND seller_sku !~ '[[:cntrl:]]');

ALTER TABLE core.fba_customer_shipments DROP CONSTRAINT fba_customer_shipments_seller_sku_check;
ALTER TABLE core.fba_customer_shipments ADD CONSTRAINT fba_customer_shipments_seller_sku_check
  CHECK (char_length(seller_sku) BETWEEN 1 AND 40 AND seller_sku = btrim(seller_sku) AND seller_sku !~ '[[:cntrl:]]');

COMMIT;
