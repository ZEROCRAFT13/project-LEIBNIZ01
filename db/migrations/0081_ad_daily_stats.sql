-- =====================================================================
-- 広告の実績を日ごとの行で残す（広告運用 追加設計書 10章・12章の1。仕様書 F14）
--   ・キーワード・ターゲットごと、検索語句ごと、広告した商品ごと、購入商品（広告した ASIN → 買われた ASIN）
--   ・Amazon 側は検索語句を65日、購入商品を60日しかさかのぼれないので、消える前にこちらに残す
--   ・1日1回、きのうまでの14日ぶんを読み直し（広告経由の売上はあとから増える）、その期間の行を入れ替える
--   ・はじめは、さかのぼれる分（60日）を31日ずつ取り直す
--   ・400日より古い行は消す。金額は円の整数。購入者の情報は入らない
--   ・これまでの14日まとめの表（ad_target_stats・ad_search_term_stats）は、変更案のためにそのまま残す
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_report_requests
  DROP CONSTRAINT ad_report_requests_report_kind_check,
  ADD CONSTRAINT ad_report_requests_report_kind_check CHECK (report_kind IN (
    'campaigns', 'targeting', 'search_terms', 'targeting_daily', 'search_terms_daily', 'advertised_product', 'purchased_product'));

CREATE TABLE core.ad_target_daily (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  metric_date   date NOT NULL,
  ad_product    text NOT NULL CHECK (ad_product IN ('sp', 'sb', 'sd')),
  campaign_id   text NOT NULL CHECK (campaign_id ~ '^[0-9]{1,30}$'),
  ad_group_id   text CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  target_id     text CHECK (target_id ~ '^[0-9]{1,30}$'),
  target_text   text NOT NULL CHECK (length(target_text) BETWEEN 1 AND 500),
  match_type    text CHECK (length(match_type) <= 60),
  impressions   integer NOT NULL CHECK (impressions >= 0),
  clicks        integer NOT NULL CHECK (clicks >= 0),
  cost          bigint NOT NULL CHECK (cost >= 0),
  sales         bigint NOT NULL CHECK (sales >= 0),
  orders        integer NOT NULL CHECK (orders >= 0),
  units         integer NOT NULL CHECK (units >= 0)
);
CREATE INDEX ON core.ad_target_daily (ad_product, metric_date);
CREATE INDEX ON core.ad_target_daily (target_id);

CREATE TABLE core.ad_search_term_daily (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  metric_date   date NOT NULL,
  ad_product    text NOT NULL CHECK (ad_product IN ('sp', 'sb')),
  campaign_id   text NOT NULL CHECK (campaign_id ~ '^[0-9]{1,30}$'),
  ad_group_id   text CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  target_id     text CHECK (target_id ~ '^[0-9]{1,30}$'),
  target_text   text NOT NULL CHECK (length(target_text) BETWEEN 1 AND 500),
  match_type    text CHECK (length(match_type) <= 60),
  search_term   text NOT NULL CHECK (length(search_term) BETWEEN 1 AND 300),
  impressions   integer NOT NULL CHECK (impressions >= 0),
  clicks        integer NOT NULL CHECK (clicks >= 0),
  cost          bigint NOT NULL CHECK (cost >= 0),
  sales         bigint NOT NULL CHECK (sales >= 0),
  orders        integer NOT NULL CHECK (orders >= 0),
  units         integer NOT NULL CHECK (units >= 0)
);
CREATE INDEX ON core.ad_search_term_daily (ad_product, metric_date);
CREATE INDEX ON core.ad_search_term_daily (search_term);

-- 広告した商品ごと（SP）。same_sku_* は、広告した SKU そのものが買われた分
CREATE TABLE core.ad_product_daily (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  metric_date     date NOT NULL,
  campaign_id     text NOT NULL CHECK (campaign_id ~ '^[0-9]{1,30}$'),
  ad_group_id     text CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  ad_id           text CHECK (ad_id ~ '^[0-9]{1,30}$'),
  asin            text CHECK (asin ~ '^[A-Z0-9]{10}$'),
  seller_sku      text CHECK (length(seller_sku) BETWEEN 1 AND 200),
  impressions     integer NOT NULL CHECK (impressions >= 0),
  clicks          integer NOT NULL CHECK (clicks >= 0),
  cost            bigint NOT NULL CHECK (cost >= 0),
  sales           bigint NOT NULL CHECK (sales >= 0),
  orders          integer NOT NULL CHECK (orders >= 0),
  units           integer NOT NULL CHECK (units >= 0),
  same_sku_sales  bigint NOT NULL CHECK (same_sku_sales >= 0),
  same_sku_orders integer NOT NULL CHECK (same_sku_orders >= 0),
  CHECK (asin IS NOT NULL OR seller_sku IS NOT NULL)
);
CREATE INDEX ON core.ad_product_daily (metric_date);
CREATE INDEX ON core.ad_product_daily (seller_sku);

-- 購入商品（SP）：広告した商品から入って、別の商品が買われた分
CREATE TABLE core.ad_purchased_daily (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  metric_date     date NOT NULL,
  campaign_id     text NOT NULL CHECK (campaign_id ~ '^[0-9]{1,30}$'),
  ad_group_id     text CHECK (ad_group_id ~ '^[0-9]{1,30}$'),
  target_id       text CHECK (target_id ~ '^[0-9]{1,30}$'),
  match_type      text CHECK (length(match_type) <= 60),
  advertised_asin text CHECK (advertised_asin ~ '^[A-Z0-9]{10}$'),
  advertised_sku  text CHECK (length(advertised_sku) BETWEEN 1 AND 200),
  purchased_asin  text NOT NULL CHECK (purchased_asin ~ '^[A-Z0-9]{10}$'),
  orders          integer NOT NULL CHECK (orders >= 0),
  units           integer NOT NULL CHECK (units >= 0),
  sales           bigint NOT NULL CHECK (sales >= 0)
);
CREATE INDEX ON core.ad_purchased_daily (metric_date);
CREATE INDEX ON core.ad_purchased_daily (purchased_asin);

GRANT SELECT, INSERT, DELETE ON core.ad_target_daily, core.ad_search_term_daily, core.ad_product_daily, core.ad_purchased_daily TO zb_app;
GRANT SELECT ON core.ad_target_daily, core.ad_search_term_daily, core.ad_product_daily, core.ad_purchased_daily TO zb_auditor;

COMMIT;
