-- =====================================================================
-- Amazon 広告 API（仕様書 F14「売上・広告サマリー」、6章「Amazon広告API」）
--   ・広告の実績（スポンサープロダクトのキャンペーンごと・日ごと）を読むだけ。入札・予算の変更はしない（変更案と承認はあとで足す）
--   ・接続は1つだけ（極東：日本のマーケットプレイスのプロファイル）。リフレッシュトークンは暗号化して auth に置く（鍵は ADS_TOKEN_KEY）
--   ・レポートは非同期：頼んだレポート（ad_report_requests）を、次の読み込みで取りに行く
--   ・金額は円の整数（API の小数は四捨五入）。売上・注文は広告経由（クリックから14日）の数字
-- =====================================================================

BEGIN;

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance', 'freee_keepalive',
                  'freee_statements', 'gmail_purchases', 'amazon_ads'));

CREATE TABLE core.ads_connections (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id      text CHECK (profile_id ~ '^[0-9]{1,20}$'),      -- 選ぶまでは空
  account_name    text CHECK (length(account_name) <= 200),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reauth', 'disconnected')),
  connected_by    bigint NOT NULL REFERENCES core.users(id),
  connected_at    timestamptz NOT NULL DEFAULT now(),
  disconnected_at timestamptz,
  last_synced_at  timestamptz,
  last_error      text CHECK (length(last_error) <= 300),
  CHECK ((status = 'disconnected') = (disconnected_at IS NOT NULL))
);
CREATE UNIQUE INDEX ads_connections_one_live ON core.ads_connections ((true)) WHERE status <> 'disconnected';
CREATE TRIGGER audit_ads_connections AFTER INSERT OR UPDATE OR DELETE ON core.ads_connections
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE TABLE auth.ads_tokens (
  connection_id     bigint PRIMARY KEY REFERENCES core.ads_connections(id),
  refresh_token_enc text NOT NULL CHECK (refresh_token_enc ~ '^v1:[A-Za-z0-9_-]+$'),  -- AES-256-GCM（鍵は Secret Manager）
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_ads_tokens AFTER INSERT OR UPDATE OR DELETE ON auth.ads_tokens
  FOR EACH ROW EXECUTE FUNCTION audit.record('connection_id');

-- 頼んだレポート（日付の範囲ごと）。できあがったら取りに行く
CREATE TABLE core.ad_report_requests (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  report_id    text NOT NULL UNIQUE CHECK (report_id ~ '^[A-Za-z0-9-]{8,80}$'),
  start_date   date NOT NULL,
  end_date     date NOT NULL,
  status       text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  row_count    integer CHECK (row_count >= 0),
  error        text CHECK (length(error) <= 300),
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  CHECK (start_date <= end_date AND end_date - start_date <= 31),
  CHECK ((status = 'pending') = (finished_at IS NULL))
);
CREATE INDEX ON core.ad_report_requests (status, requested_at);

CREATE TABLE core.ad_campaigns (
  campaign_id   text PRIMARY KEY CHECK (campaign_id ~ '^[0-9]{1,30}$'),
  ad_product    text NOT NULL DEFAULT 'sp' CHECK (ad_product IN ('sp', 'sb', 'sd')),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  state         text CHECK (length(state) <= 30),
  daily_budget  bigint CHECK (daily_budget >= 0),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.ad_campaign_daily (
  metric_date  date NOT NULL,
  campaign_id  text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  impressions  integer NOT NULL CHECK (impressions >= 0),
  clicks       integer NOT NULL CHECK (clicks >= 0),
  cost         bigint NOT NULL CHECK (cost >= 0),      -- 広告費（円）
  sales        bigint NOT NULL CHECK (sales >= 0),     -- 広告経由の売上（円。クリックから14日）
  orders       integer NOT NULL CHECK (orders >= 0),
  units        integer NOT NULL CHECK (units >= 0),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (metric_date, campaign_id)
);

GRANT SELECT, INSERT, UPDATE ON core.ads_connections TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ads_connections_id_seq TO zb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.ads_tokens TO zb_app;
GRANT SELECT, INSERT, UPDATE ON core.ad_report_requests, core.ad_campaigns, core.ad_campaign_daily TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ad_report_requests_id_seq TO zb_app;
GRANT SELECT ON core.ads_connections, core.ad_report_requests, core.ad_campaigns, core.ad_campaign_daily TO zb_auditor;

COMMIT;
