-- =====================================================================
-- 代行業者への前払いと輸入の買い付けを freee に記帳する（仕様書 F8「freee への記帳」）
--   ・前払い：銀行口座から「前払いの口座」（freee のその他の決済口座。例：イーウーパスポート前払い）への
--     口座振替（freee の取引（振替））として登録する。前払いの残高が freee の口座の残高になる
--   ・輸入の買い付け：原価を確定したら、支出の取引として、前払いの口座から払った（決済あり）で登録する。
--     商品代と諸費用（輸入消費税以外）は仕入高、輸入消費税は別の科目・税区分の行
--   ・freee の取引（収入・支出）と取引（振替）は番号が別なので、どちらかを freee_kind で持つ
-- =====================================================================

BEGIN;

ALTER TABLE core.freee_deals DROP CONSTRAINT freee_deals_source_type_check;
ALTER TABLE core.freee_deals ADD CONSTRAINT freee_deals_source_type_check
  CHECK (source_type IN ('purchase', 'amazon_settlement', 'agent_prepayment'));
ALTER TABLE core.freee_deals
  ADD COLUMN freee_kind text NOT NULL DEFAULT 'deal' CHECK (freee_kind IN ('deal', 'transfer')),
  DROP CONSTRAINT freee_deals_freee_deal_id_key,
  ADD CONSTRAINT freee_deals_freee_id_uq UNIQUE (freee_kind, freee_deal_id),
  ADD CONSTRAINT freee_deals_transfer_source CHECK ((freee_kind = 'transfer') = (source_type = 'agent_prepayment'));

ALTER TABLE core.freee_settings DROP CONSTRAINT freee_settings_key_check;
ALTER TABLE core.freee_settings ADD CONSTRAINT freee_settings_key_check CHECK (key IN (
  'purchase_account_item', 'purchase_tax_code', 'section_manufacturing',
  'amazon_sales_account', 'amazon_sales_tax_code', 'amazon_fee_account', 'amazon_fee_tax_code', 'amazon_ads_account',
  'section_sales', 'section_marketing', 'amazon_deposit_walletable',
  'import_goods_account', 'import_goods_tax_code', 'import_vat_account', 'import_vat_tax_code',
  'import_prepaid_wallet', 'prepay_from_bank'));

-- 前払いの記録は、freee に登録したら消せない（取り違えを直すときは freee と両方で）
CREATE FUNCTION core.agent_prepayments_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.freee_deals WHERE source_type = 'agent_prepayment' AND source_id = OLD.id AND status = 'registered') THEN
    RAISE EXCEPTION 'freee に登録した前払いは変えられません（前払い %）', OLD.id;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER agent_prepayments_guard BEFORE UPDATE OR DELETE ON core.agent_prepayments
  FOR EACH ROW EXECUTE FUNCTION core.agent_prepayments_guard();

COMMIT;
