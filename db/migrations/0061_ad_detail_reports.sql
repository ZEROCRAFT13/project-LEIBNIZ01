-- =====================================================================
-- キーワード・ターゲットごと、検索語句ごとの広告の実績（仕様書 F14：入札とキーワードの変更案の材料）
--   ・1日1回、きのうまでの14日ぶんをまとめて読む。種類（SP・SB・SD）ごとに、新しいレポートで丸ごと入れ替える
--   ・検索語句は、お客様が Amazon で検索した言葉（Amazon がまとめたもの）。個人を特定する情報は入らない
--   ・金額は円の整数
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_report_requests
  ADD COLUMN report_kind text NOT NULL DEFAULT 'campaigns' CHECK (report_kind IN ('campaigns', 'targeting', 'search_terms'));

CREATE TABLE core.ad_target_stats (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ad_product    text NOT NULL CHECK (ad_product IN ('sp', 'sb', 'sd')),
  period_start  date NOT NULL,
  period_end    date NOT NULL CHECK (period_end >= period_start),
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
CREATE INDEX ON core.ad_target_stats (ad_product);
CREATE INDEX ON core.ad_target_stats (target_id);

CREATE TABLE core.ad_search_term_stats (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ad_product    text NOT NULL CHECK (ad_product IN ('sp', 'sb')),
  period_start  date NOT NULL,
  period_end    date NOT NULL CHECK (period_end >= period_start),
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
CREATE INDEX ON core.ad_search_term_stats (ad_product);
CREATE INDEX ON core.ad_search_term_stats (campaign_id);

GRANT SELECT, INSERT, DELETE ON core.ad_target_stats, core.ad_search_term_stats TO zb_app;
GRANT SELECT ON core.ad_target_stats, core.ad_search_term_stats TO zb_auditor;

COMMIT;
