-- =====================================================================
-- 広告の中身を読む（仕様書 F14。変更案・作成の土台）
--   ・キャンペーン・広告グループ・広告（どの ASIN を広告しているか）・ターゲット（キーワード・商品・カテゴリ・オートの種類）と、
--     今の入札額・予算を、広告 API から写しておく。SP・SB は Ads API v1、SD は従来の SD の API で読む
--   ・読むのは配信中・一時停止のものだけ。読み込みで見えなくなったもの（アーカイブ・削除）は state を ARCHIVED にする
--   ・入札額・予算は円の整数（日本の広告は円単位）
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaigns
  ADD COLUMN delivery_status text CHECK (length(delivery_status) <= 30),
  ADD COLUMN targeting       text CHECK (targeting IN ('auto', 'manual')),   -- SP のオート・マニュアル
  ADD COLUMN cost_type       text CHECK (length(cost_type) <= 20),           -- SD・SB の課金（CPC・VCPM など）
  ADD COLUMN synced_at       timestamptz;

ALTER TABLE core.ads_connections ADD COLUMN structure_synced_at timestamptz;

CREATE TABLE core.ad_groups (
  ad_group_id  text PRIMARY KEY CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  campaign_id  text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  ad_product   text NOT NULL CHECK (ad_product IN ('sp', 'sb', 'sd')),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  state        text NOT NULL CHECK (state IN ('ENABLED', 'PAUSED', 'ARCHIVED')),
  default_bid  integer CHECK (default_bid >= 0),
  synced_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.ad_groups (campaign_id);

CREATE TABLE core.ad_ads (
  ad_id        text PRIMARY KEY CHECK (ad_id ~ '^[0-9]{1,30}$'),
  ad_group_id  text NOT NULL CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  campaign_id  text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  ad_product   text NOT NULL CHECK (ad_product IN ('sp', 'sb', 'sd')),
  state        text NOT NULL CHECK (state IN ('ENABLED', 'PAUSED', 'ARCHIVED')),
  asins        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(asins) <= 100),
  seller_skus  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(seller_skus) <= 100),
  synced_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.ad_ads (campaign_id);
CREATE INDEX ON core.ad_ads USING gin (asins);

CREATE TABLE core.ad_targets (
  target_id    text PRIMARY KEY CHECK (target_id ~ '^[0-9]{1,30}$'),
  campaign_id  text NOT NULL REFERENCES core.ad_campaigns(campaign_id),
  ad_group_id  text CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  ad_product   text NOT NULL CHECK (ad_product IN ('sp', 'sb', 'sd')),
  level        text NOT NULL CHECK (level IN ('campaign', 'ad_group')),
  target_type  text NOT NULL CHECK (target_type IN ('keyword', 'product', 'category', 'theme', 'audience', 'other')),
  negative     boolean NOT NULL DEFAULT false,
  match_type   text CHECK (length(match_type) <= 60),
  expression   text NOT NULL CHECK (length(expression) BETWEEN 1 AND 500),   -- キーワード・ASIN・カテゴリなど
  state        text NOT NULL CHECK (state IN ('ENABLED', 'PAUSED', 'ARCHIVED')),
  bid          integer CHECK (bid >= 0),                                      -- 空なら広告グループの入札額
  synced_at    timestamptz NOT NULL DEFAULT now(),
  CHECK ((level = 'ad_group') = (ad_group_id IS NOT NULL))
);
CREATE INDEX ON core.ad_targets (campaign_id);
CREATE INDEX ON core.ad_targets (ad_group_id);

GRANT SELECT, INSERT, UPDATE ON core.ad_groups, core.ad_ads, core.ad_targets TO zb_app;
GRANT SELECT ON core.ad_groups, core.ad_ads, core.ad_targets TO zb_auditor;

COMMIT;
