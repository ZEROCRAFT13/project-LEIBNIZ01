-- =====================================================================
-- FBA のお客様への出荷（仕様書 F4）：保証と製品登録の期限を「お客様への出荷日」から数えるための、発送日の記録
--   ・Amazon の FBA 出荷レポート（GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA）を、月ごとに頼んで入れる
--   ・入れるのは注文番号・セラー SKU・発送した時刻・数だけ。配送先（市区町村・郵便番号）と金額は、読まずに捨てる（ルール2）
--   ・どの個体が届いたかは、ここでは分からない（製品登録や問い合わせのときに分かる）
--   ・core.units.shipped_at は、FBA では倉庫に送った日。ここの shipped_at とはちがう
-- =====================================================================
BEGIN;

CREATE TABLE core.fba_customer_shipments (
  order_no   text NOT NULL CHECK (order_no ~ '^[0-9]{3}-[0-9]{7}-[0-9]{7}$'),
  seller_sku text NOT NULL CHECK (seller_sku ~ '^[!-~]{1,40}$'),
  shipped_at timestamptz NOT NULL,
  qty        integer NOT NULL CHECK (qty > 0),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (order_no, seller_sku, shipped_at)
);

-- 出荷レポートは月ごとに頼む（data_date は、その月の1日）
ALTER TABLE core.amazon_report_requests
  DROP CONSTRAINT amazon_report_requests_report_type_check,
  ADD CONSTRAINT amazon_report_requests_report_type_check CHECK (report_type IN (
    'GET_MERCHANT_LISTINGS_ALL_DATA', 'GET_SALES_AND_TRAFFIC_REPORT', 'GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA')),
  DROP CONSTRAINT amazon_report_requests_data_date,
  ADD CONSTRAINT amazon_report_requests_data_date CHECK ((report_type <> 'GET_MERCHANT_LISTINGS_ALL_DATA') = (data_date IS NOT NULL));

GRANT SELECT, INSERT, UPDATE ON core.fba_customer_shipments TO zb_app;
GRANT SELECT ON core.fba_customer_shipments TO zb_auditor;

COMMIT;
