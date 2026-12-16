-- =====================================================================
-- Amazon の出品詳細レポート（GET_MERCHANT_LISTINGS_ALL_DATA）の取り込み（SP-API。読むだけ）
--   ・セラー SKU・ASIN・商品名・出荷方法・状態を毎日読んで残す（core.amazon_report_listings）。個人情報は入らない
--   ・機種へのひもづけ（core.amazon_listings）は人が画面で決める（提案はプログラムが出す）。
--     ひもづけると在庫・自社出荷の出品数の ToDo につながるため、自動ではひもづけない
--   ・頼んだレポートは core.amazon_report_requests で追う（頼む → できたら取る）
-- =====================================================================
BEGIN;

CREATE TABLE core.amazon_report_listings (
  seller_sku   text PRIMARY KEY CHECK (seller_sku ~ '^[!-~]{1,40}$'),
  asin         text CHECK (asin ~ '^[A-Z0-9]{10}$'),
  item_name    text CHECK (length(item_name) <= 500),
  fulfillment  text NOT NULL CHECK (fulfillment IN ('fba', 'fbm')),
  status       text CHECK (length(status) <= 40),
  price        integer CHECK (price >= 0),
  quantity     integer CHECK (quantity >= 0),
  open_date    text CHECK (length(open_date) <= 40),
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  seen_at      timestamptz NOT NULL DEFAULT now(),
  gone_at      timestamptz           -- 最新のレポートになかった（出品を消した）
);

CREATE TABLE core.amazon_report_requests (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_type  text NOT NULL CHECK (report_type IN ('GET_MERCHANT_LISTINGS_ALL_DATA')),
  report_id    text NOT NULL CHECK (report_id ~ '^[0-9A-Za-z_-]{1,64}$'),
  status       text NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  rows_read    integer CHECK (rows_read >= 0),
  error        text CHECK (length(error) <= 300),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX ON core.amazon_report_requests (report_type, requested_at DESC);

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance', 'freee_keepalive',
                  'freee_statements', 'gmail_purchases', 'amazon_ads', 'gmail_inbox', 'amazon_ads_hourly', 'amazon_listings'));

GRANT SELECT, INSERT, UPDATE ON core.amazon_report_listings, core.amazon_report_requests TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.amazon_report_requests_id_seq TO zb_app;
GRANT SELECT ON core.amazon_report_listings, core.amazon_report_requests TO zb_auditor;

COMMIT;
