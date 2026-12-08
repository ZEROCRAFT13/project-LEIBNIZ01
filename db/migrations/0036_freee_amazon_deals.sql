-- =====================================================================
-- Amazon の入金を freee に記帳する（仕様書 F8「freee への記帳」の Amazon の入金）
--   ・送った取引の元データに、Amazon の入金のまとまり（amazon_settlement）を足す
--   ・事業所ごとの選択に、売上・手数料・広告費の勘定科目と税区分、販売・マーケティングの部門、
--     Amazon からの入金先の口座を足す
-- =====================================================================

BEGIN;

ALTER TABLE core.freee_deals DROP CONSTRAINT freee_deals_source_type_check;
ALTER TABLE core.freee_deals ADD CONSTRAINT freee_deals_source_type_check
  CHECK (source_type IN ('purchase', 'amazon_settlement'));

ALTER TABLE core.freee_settings DROP CONSTRAINT freee_settings_key_check;
ALTER TABLE core.freee_settings ADD CONSTRAINT freee_settings_key_check CHECK (key IN (
  'purchase_account_item', 'purchase_tax_code', 'section_manufacturing',
  'amazon_sales_account', 'amazon_sales_tax_code', 'amazon_fee_account', 'amazon_fee_tax_code', 'amazon_ads_account',
  'section_sales', 'section_marketing', 'amazon_deposit_walletable'));

COMMIT;
