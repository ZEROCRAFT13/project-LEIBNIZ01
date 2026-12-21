-- =====================================================================
-- 広告の方針表と週1回の診断（広告運用 追加設計書 5章・6章・9章・10章。仕様書 F14）
--   ・方針表：シリーズごとの TACoS の目標と「決めた割合」（目標の ACOS ＝ 損益分岐 × 割合）、機種の役割。決める・変えるのは人だけ
--   ・ビジネスレポート（SP-API の売上・トラフィック。子 ASIN ごと・日ごと）：セッション・ページビュー・注文の数・売上
--   ・診断：週1回、シリーズごとに数字（プログラム）と「広告で直すこと」「ページで直すこと」（Claude。入力にない数字は使わない）
--   ・どれも購入者の情報は入らない。金額は円の整数
-- =====================================================================
BEGIN;

CREATE TABLE core.ad_series_policies (
  series_key        text PRIMARY KEY CHECK (series_key ~ '^(series|sku):[0-9]{1,18}$'),
  tacos_target_pct  numeric(4,1) CHECK (tacos_target_pct > 0 AND tacos_target_pct <= 100),
  ratio_pct         smallint CHECK (ratio_pct BETWEEN 50 AND 100),
  auto_share_pct    smallint CHECK (auto_share_pct BETWEEN 0 AND 100),
  updated_by        bigint NOT NULL REFERENCES core.users(id),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE core.ad_sku_roles (
  sku_id      bigint PRIMARY KEY REFERENCES core.skus(id),
  role        text NOT NULL CHECK (role IN ('main', 'normal', 'spec_only', 'none')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 200),
  updated_by  bigint NOT NULL REFERENCES core.users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 方針表を決める・変えるのは人だけ（自動の処理は読むだけ）。消さない
CREATE FUNCTION core.ad_policy_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '広告の方針表は消せません（値を変えてください）';
  END IF;
  IF coalesce(current_setting('app.actor_kind', true), '') <> 'user' THEN
    RAISE EXCEPTION '広告の方針表を決める・変えるのは人だけです';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ad_series_policies_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_series_policies FOR EACH ROW EXECUTE FUNCTION core.ad_policy_guard();
CREATE TRIGGER ad_sku_roles_guard BEFORE INSERT OR UPDATE OR DELETE ON core.ad_sku_roles FOR EACH ROW EXECUTE FUNCTION core.ad_policy_guard();
CREATE TRIGGER audit_ad_series_policies AFTER INSERT OR UPDATE OR DELETE ON core.ad_series_policies FOR EACH ROW EXECUTE FUNCTION audit.record('series_key');
CREATE TRIGGER audit_ad_sku_roles AFTER INSERT OR UPDATE OR DELETE ON core.ad_sku_roles FOR EACH ROW EXECUTE FUNCTION audit.record('sku_id');

-- ビジネスレポート（売上・トラフィック）を1日ずつ頼む
ALTER TABLE core.amazon_report_requests
  DROP CONSTRAINT amazon_report_requests_report_type_check,
  ADD CONSTRAINT amazon_report_requests_report_type_check CHECK (report_type IN ('GET_MERCHANT_LISTINGS_ALL_DATA', 'GET_SALES_AND_TRAFFIC_REPORT')),
  ADD COLUMN data_date date,
  ADD CONSTRAINT amazon_report_requests_data_date CHECK ((report_type = 'GET_SALES_AND_TRAFFIC_REPORT') = (data_date IS NOT NULL));

CREATE TABLE core.asin_traffic_daily (
  metric_date  date NOT NULL,
  asin         text NOT NULL CHECK (asin ~ '^[A-Z0-9]{10}$'),
  parent_asin  text CHECK (parent_asin ~ '^[A-Z0-9]{10}$'),
  sessions     integer NOT NULL CHECK (sessions >= 0),
  page_views   integer NOT NULL CHECK (page_views >= 0),
  units        integer NOT NULL CHECK (units >= 0),
  sales        bigint NOT NULL CHECK (sales >= 0),
  PRIMARY KEY (metric_date, asin)
);

CREATE TABLE core.ad_diagnoses (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  week_start   date NOT NULL,
  series_key   text NOT NULL CHECK (series_key ~ '^(series|sku):[0-9]{1,18}$'),
  series_name  text NOT NULL CHECK (length(series_name) BETWEEN 1 AND 200),
  metrics      jsonb NOT NULL CHECK (jsonb_typeof(metrics) = 'object'),
  ad_fixes     jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(ad_fixes) = 'array' AND jsonb_array_length(ad_fixes) <= 3),
  page_fixes   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(page_fixes) = 'array' AND jsonb_array_length(page_fixes) <= 3),
  ai_call_id   bigint REFERENCES core.ai_calls(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (week_start, series_key)
);

GRANT SELECT, INSERT, UPDATE ON core.ad_series_policies, core.ad_sku_roles TO zb_app;
GRANT SELECT, INSERT, DELETE ON core.asin_traffic_daily TO zb_app;
GRANT SELECT, INSERT, UPDATE ON core.ad_diagnoses TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ad_diagnoses_id_seq TO zb_app;
GRANT SELECT ON core.ad_series_policies, core.ad_sku_roles, core.asin_traffic_daily, core.ad_diagnoses TO zb_auditor;

COMMIT;
