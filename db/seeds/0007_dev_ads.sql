-- 開発用: 広告の画面（/ads・/ads/new）に中身を出すためのデータ
--   すべて作り物。キャンペーン・広告グループなどの ID は 44000… にそろえてある（Amazon の本物の ID ではない）
--   日付は流した日から数える。数字は決まった式で出すので、同じ日に流せば同じ数字になる
--   小物（部品の出品）の機種はほかのダミーデータにないので、「小物の広告のキーワード候補」は出ない
BEGIN;
-- 上限・方針・役割・自動運用・セールを決められるのは人だけなので、代表として入れる
SELECT set_config('app.actor_kind', 'user', true),
       set_config('app.actor_user_id', (SELECT id::text FROM core.users WHERE email = 'owner@zerobit.example'), true);

CREATE TEMP TABLE t ON COMMIT DROP AS
SELECT (now() AT TIME ZONE 'Asia/Tokyo')::date AS today,
       ((now() AT TIME ZONE 'Asia/Tokyo')::date)::timestamp AT TIME ZONE 'Asia/Tokyo' AS midnight,
       (SELECT id FROM core.users WHERE email = 'owner@zerobit.example') AS owner,
       (SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5') AS sku5060,
       (SELECT id FROM core.skus WHERE code = 'ZB-G5070-R7') AS sku5070,
       (SELECT id FROM core.amazon_listings WHERE seller_sku = 'ZB-G5060-R5-FBA') AS l5060,
       (SELECT id FROM core.amazon_listings WHERE seller_sku = 'ZB-G5070-R7-FBA') AS l5070;

-- ---------- キャンペーンと中身 ----------
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting, cost_type, delivery_status, synced_at) VALUES
  ('44000001', 'sp', 'ダミー SP オート RTX 5060 Ti',      'ENABLED',  2000, 'auto',   NULL,  'DELIVERING', now()),
  ('44000002', 'sp', 'ダミー SP マニュアル RTX 5070',     'ENABLED',  3000, 'manual', NULL,  'DELIVERING', now()),
  ('44000003', 'sb', 'ダミー SB 動画 RTX 5070',           'ENABLED',  1500, NULL,     'cpc', 'DELIVERING', now()),
  ('44000004', 'sd', 'ダミー SD 見た人にもう一度',        'PAUSED',   1000, NULL,     'cpc', NULL,         now()),
  ('44000005', 'sp', 'ダミー 削除した広告（一覧に出ない）', 'ARCHIVED', 500,  'auto',   NULL,  NULL,         now());

INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES
  ('44000011', '44000001', 'sp', 'オート',       'ENABLED', 60),
  ('44000012', '44000002', 'sp', '主力',         'ENABLED', 80),
  ('44000013', '44000003', 'sb', '動画',         'ENABLED', 70),
  ('44000014', '44000004', 'sd', '見た人',       'ENABLED', 50);

INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins, seller_skus) VALUES
  ('44000021', '44000011', '44000001', 'sp', 'ENABLED', '{B0ZBDUMMY1}', '{ZB-G5060-R5-FBA}'),
  ('44000022', '44000012', '44000002', 'sp', 'ENABLED', '{B0ZBDUMMY2}', '{ZB-G5070-R7-FBA}'),
  ('44000023', '44000013', '44000003', 'sb', 'ENABLED', '{B0ZBDUMMY2}', '{}'),
  ('44000024', '44000014', '44000004', 'sd', 'ENABLED', '{B0ZBDUMMY2}', '{ZB-G5070-R7-FBA}');

INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, negative, match_type, expression, state, bid) VALUES
  ('44000031', '44000001', '44000011', 'sp', 'ad_group', 'theme',   false, 'KEYWORDS_CLOSE_MATCH', 'KEYWORDS_CLOSE_MATCH', 'ENABLED', 60),
  ('44000032', '44000002', '44000012', 'sp', 'ad_group', 'keyword', false, 'EXACT',  'ゲーミングpc rtx5070',   'ENABLED', 90),
  ('44000033', '44000002', '44000012', 'sp', 'ad_group', 'keyword', false, 'PHRASE', 'ゲーミングpc 高性能',    'ENABLED', 70),
  ('44000034', '44000002', '44000012', 'sp', 'ad_group', 'keyword', true,  'EXACT',  'ゲーミングpc 中古',      'ENABLED', NULL),
  ('44000035', '44000003', '44000013', 'sb', 'ad_group', 'keyword', false, 'PHRASE', 'ゲーミングpc',           'ENABLED', 70);

-- ---------- 日ごとの実績（昨日までの90日） ----------
INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units)
SELECT t.today - d, c.id, c.clicks * 160 + d % 7 * 40, c.clicks + d % 5, (c.clicks + d % 5) * c.cpc,
       CASE WHEN d % c.every = 0 THEN c.price ELSE 0 END, CASE WHEN d % c.every = 0 THEN 1 ELSE 0 END, CASE WHEN d % c.every = 0 THEN 1 ELSE 0 END
  FROM t, generate_series(1, 90) AS d,
       (VALUES ('44000001', 22, 55, 4, 239800), ('44000002', 30, 82, 5, 349800), ('44000003', 12, 65, 11, 349800), ('44000004', 4, 48, 40, 349800))
         AS c(id, clicks, cpc, every, price);

INSERT INTO core.ad_product_daily (metric_date, campaign_id, ad_group_id, ad_id, asin, seller_sku, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders)
SELECT d.metric_date, d.campaign_id, a.ad_group_id, a.ad_id, a.asins[1], a.seller_skus[1], d.impressions, d.clicks, d.cost, d.sales, d.orders, d.units,
       CASE WHEN d.metric_date = t.today - 20 THEN 0 ELSE d.sales END, CASE WHEN d.metric_date = t.today - 20 THEN 0 ELSE d.orders END
  FROM t, core.ad_campaign_daily d JOIN core.ad_ads a USING (campaign_id) WHERE d.campaign_id IN ('44000001', '44000002');

-- 20日前は、広告した機種とちがう機種が売れた
INSERT INTO core.ad_purchased_daily (metric_date, campaign_id, ad_group_id, target_id, match_type, advertised_asin, advertised_sku, purchased_asin, orders, units, sales)
SELECT t.today - 20, '44000001', '44000011', '44000031', NULL, 'B0ZBDUMMY1', 'ZB-G5060-R5-FBA', 'B0ZBDUMMY2', 1, 1, 239800 FROM t
UNION ALL
SELECT t.today - 20, '44000002', '44000012', '44000032', 'EXACT', 'B0ZBDUMMY2', 'ZB-G5070-R7-FBA', 'B0ZBDUMMY1', 1, 1, 349800 FROM t;

INSERT INTO core.ad_target_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, match_type, impressions, clicks, cost, sales, orders, units)
SELECT t.today - d, k.ad_product, k.campaign_id, k.ad_group_id, k.target_id, k.expression, k.match_type, 900 + d % 7 * 30, 6 + d % 4, (6 + d % 4) * coalesce(k.bid, 60),
       CASE WHEN d % 15 = 0 THEN 349800 ELSE 0 END, CASE WHEN d % 15 = 0 THEN 1 ELSE 0 END, CASE WHEN d % 15 = 0 THEN 1 ELSE 0 END
  FROM t, generate_series(1, 60) AS d, core.ad_targets k WHERE k.campaign_id LIKE '440000%' AND NOT k.negative;

CREATE TEMP TABLE terms (campaign_id text, ad_group_id text, target_id text, ad_product text, target_text text, match_type text, term text, clicks int, cpc int, every int, price int) ON COMMIT DROP;
INSERT INTO terms VALUES
  ('44000001', '44000011', '44000031', 'sp', 'KEYWORDS_CLOSE_MATCH', NULL,     'ゲーミングpc rtx5060ti',     5, 55, 12, 239800),
  ('44000001', '44000011', '44000031', 'sp', 'KEYWORDS_CLOSE_MATCH', NULL,     'ゲーミングノートパソコン',   4, 58, 999, 0),
  ('44000001', '44000011', '44000031', 'sp', 'KEYWORDS_CLOSE_MATCH', NULL,     'rtx 5060 ti',                3, 52, 999, 0),
  ('44000002', '44000012', '44000032', 'sp', 'ゲーミングpc rtx5070', 'EXACT',  'ゲーミングpc rtx5070',       8, 88, 13, 349800),
  ('44000002', '44000012', '44000033', 'sp', 'ゲーミングpc 高性能',  'PHRASE', 'ゲーミングpc 高性能 おすすめ', 4, 70, 999, 0),
  ('44000003', '44000013', '44000035', 'sb', 'ゲーミングpc',         'PHRASE', 'ゲーミングpc デスクトップ',  5, 65, 25, 349800);
INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, ad_group_id, target_id, target_text, match_type, search_term, impressions, clicks, cost, sales, orders, units)
SELECT t.today - d, x.ad_product, x.campaign_id, x.ad_group_id, x.target_id, x.target_text, x.match_type, x.term, x.clicks * 120, x.clicks, x.clicks * x.cpc,
       CASE WHEN d % x.every = 0 THEN x.price ELSE 0 END, CASE WHEN d % x.every = 0 THEN 1 ELSE 0 END, CASE WHEN d % x.every = 0 THEN 1 ELSE 0 END
  FROM t, terms x, generate_series(1, 30) AS d;

-- 期間の合計（画面の「検索語句（広告費の多い順）」）は、日ごとの数字から作る
INSERT INTO core.ad_search_term_stats (ad_product, period_start, period_end, campaign_id, ad_group_id, target_id, target_text, match_type, search_term, impressions, clicks, cost, sales, orders, units)
SELECT s.ad_product, t.today - 14, t.today - 1, s.campaign_id, s.ad_group_id, s.target_id, s.target_text, s.match_type, s.search_term, sum(s.impressions), sum(s.clicks), sum(s.cost), sum(s.sales), sum(s.orders), sum(s.units)
  FROM t, core.ad_search_term_daily s WHERE s.campaign_id LIKE '440000%' AND s.metric_date >= t.today - 14 GROUP BY t.today, 1, 4, 5, 6, 7, 8, 9;
INSERT INTO core.ad_target_stats (ad_product, period_start, period_end, campaign_id, ad_group_id, target_id, target_text, match_type, impressions, clicks, cost, sales, orders, units)
SELECT s.ad_product, t.today - 14, t.today - 1, s.campaign_id, s.ad_group_id, s.target_id, s.target_text, s.match_type, sum(s.impressions), sum(s.clicks), sum(s.cost), sum(s.sales), sum(s.orders), sum(s.units)
  FROM t, core.ad_target_daily s WHERE s.campaign_id LIKE '440000%' AND s.metric_date >= t.today - 14 GROUP BY t.today, 1, 4, 5, 6, 7, 8;

-- ---------- 上限・方針・役割 ----------
INSERT INTO core.ad_budget_cap (daily_cap, set_by) SELECT 10000, owner FROM t;
INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) SELECT 'pc', 9000, owner FROM t;
INSERT INTO core.ad_series_policies (series_key, tacos_target_pct, ratio_pct, auto_share_pct, updated_by) SELECT 'sku:' || sku5070, 8.0, 80, 30, owner FROM t;
INSERT INTO core.ad_sku_roles (sku_id, role, note, updated_by) SELECT sku5070, 'main', 'ダミー：入口の機種', owner FROM t;

-- ---------- 時間帯の自動運用（今日の0時から1時間ごとの使い具合と、変えた記録） ----------
INSERT INTO core.ad_budget_usage (campaign_id, captured_at, usage_pct, budget)
SELECT c.campaign_id, h, least(100, 3 + extract(hour FROM h AT TIME ZONE 'Asia/Tokyo') * 4), c.daily_budget
  FROM t, generate_series(t.midnight, now(), interval '1 hour') AS h, core.ad_campaigns c WHERE c.campaign_id IN ('44000001', '44000002', '44000003');
WITH r AS (
  INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, max_bid, approved_by, approved_at)
  SELECT 'active', 17, 23, 50, 130, 200, owner, now() - interval '10 days' FROM t RETURNING id
), c AS (
  INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) SELECT r.id, x FROM r, unnest(ARRAY['44000001', '44000002']) AS x
), b AS (
  INSERT INTO core.ad_pacing_bases (rule_id, target_id, campaign_id, base_bid, last_bid) SELECT r.id, '44000032', '44000002', 90, 90 FROM r
)
INSERT INTO core.ad_auto_changes (rule_id, campaign_id, at, hour_jst, usage_pct, multiplier_pct, targets_changed, reason, ok, error)
SELECT r.id, x.campaign_id, t.midnight - x.ago, x.hour, x.usage, x.pct, x.n, x.reason, x.ok, x.error
  FROM r, t, (VALUES
    ('44000002', interval '6 hours', 18, 55.0, 130, 2, 'ダミー：夜の時間帯なので、入札を基本の130%にしました', true,  NULL),
    ('44000001', interval '6 hours', 18, 48.0, 130, 0, 'ダミー：夜の時間帯なので、入札を基本の130%にします',     false, 'ダミー：Amazon の返事がありませんでした')
  ) AS x(campaign_id, ago, hour, usage, pct, n, reason, ok, error);

-- ---------- 変更案（承認待ち・失敗・決まったもの） ----------
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, ad_group_id, target_id, keyword, match_type, current_value, proposed_value, reason, basis, ai_note, status, created_at, decided_by, decided_at, applied_at, error, origin, new_name)
SELECT x.kind, x.ad_product, x.campaign_id, x.ad_group_id, x.target_id, x.keyword, x.match_type, x.cur, x.next, 'ダミー：' || x.reason, x.basis::jsonb, x.ai_note, x.status,
       now() - make_interval(days => x.ago, hours => 1),
       CASE WHEN x.status IN ('applied', 'failed', 'rejected') THEN t.owner END,
       CASE WHEN x.status IN ('applied', 'failed', 'rejected') THEN now() - make_interval(days => x.ago) END,
       CASE WHEN x.status = 'applied' THEN now() - make_interval(days => x.ago) END,
       x.error, x.origin, x.new_name
  FROM t, (VALUES
    ('budget',           'sp', '44000002', NULL,       NULL,       NULL,                       NULL,    3000, 3600, '直近7日のうち5日で予算を使い切り、ACOS が目標の中です。', '{}', 'ダミーの補足：夜の時間帯に予算が足りていません。', 'proposed', 0, NULL, 'rule', NULL),
    ('bid',              'sp', '44000002', '44000012', '44000032', NULL,                       NULL,    90,   84,   'ACOS が目標より少し高いので、入札を下げます。',           '{}', NULL, 'proposed', 0, NULL, 'rule', NULL),
    ('keyword_add',      'sp', '44000002', '44000012', NULL,       'ゲーミングpc rtx5070 白',  'EXACT', NULL, 85,   'オートの広告で売れた語句です。',                         '{}', NULL, 'proposed', 0, NULL, 'rule', NULL),
    ('keyword_negative', 'sp', '44000001', '44000011', NULL,       'ゲーミングノートパソコン', 'EXACT', NULL, NULL, 'デスクトップの広告と関係のない語句です。',               '{"basisKind":"関連性"}', NULL, 'proposed', 0, NULL, 'rule', NULL),
    ('pause',            'sb', '44000003', NULL,       NULL,       NULL,                       NULL,    NULL, NULL, '広告している機種の、売れる在庫がなくなりました。',       '{}', NULL, 'failed',   1, 'ダミー：Amazon の返事がありませんでした', 'rule', NULL),
    ('budget',           'sp', '44000001', NULL,       NULL,       NULL,                       NULL,    1500, 2000, '予算を使い切る日が続きました。',                         '{}', NULL, 'applied',  5, NULL, 'rule', NULL),
    ('keyword_negative', 'sp', '44000001', '44000011', NULL,       'ゲーミングチェア',         'EXACT', NULL, NULL, 'パソコンと関係のない語句です。',                         '{"basisKind":"関連性"}', NULL, 'applied',  9, NULL, 'rule', NULL),
    ('keyword_negative', 'sp', '44000002', '44000012', NULL,       'ゲーミングpc 白',          'EXACT', NULL, NULL, '売れていない語句です。',                                 '{"basisKind":"関連性"}', NULL, 'rejected', 9, NULL, 'rule', NULL),
    ('bid',              'sp', '44000002', '44000012', '44000033', NULL,                       NULL,    70,   76,   '売れている語句なので、入札を上げます。',                 '{}', NULL, 'expired',  3, NULL, 'rule', NULL),
    ('rename',           'sd', '44000004', NULL,       NULL,       NULL,                       NULL,    NULL, NULL, '画面で名前を変えました。',                               '{}', NULL, 'applied',  7, NULL, 'manual', 'ダミー SD 見た人にもう一度')
  ) AS x(kind, ad_product, campaign_id, ad_group_id, target_id, keyword, match_type, cur, next, reason, basis, ai_note, status, ago, error, origin, new_name);

-- ---------- 新しい広告の下書き ----------
WITH call AS (
  INSERT INTO core.ai_calls (route, model, model_version, purpose, contains_pii, status) VALUES ('claude', 'dummy', 'dummy', 'ads_campaign_plan', false, 'ok') RETURNING id
), d AS (
  INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, tactic, sd_targets, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, sp_targets, extra_groups, ai_note, ai_call_id, created_by)
  SELECT x.ad_product, x.targeting, x.name, x.listing_id, x.budget, x.bid, x.keywords::jsonb, x.tactic, x.sd_targets::jsonb, x.sb_format, x.brand_id, x.brand, x.video, x.video_version, x.sp_targets::jsonb, x.extra::jsonb, x.ai_note,
         CASE WHEN x.ai_note IS NOT NULL THEN call.id END, t.owner
    FROM t, call, LATERAL (VALUES
      ('sp', 'manual', 'ダミー下書き SP マニュアル', t.l5070, 800, 70, '[{"keyword":"ゲーミングpc 4k","matchType":"EXACT","bid":85},{"keyword":"ゲーミングpc 高スペック","matchType":"PHRASE","bid":null}]',
       NULL, '[]', NULL, NULL, NULL, NULL, NULL, '[]',
       '[{"key":"spec1","name":"スペック指名 RTX 5060 Ti","listingIds":[' || t.l5060 || '],"keywords":[{"keyword":"rtx5060ti 搭載pc","matchType":"EXACT","bid":60}]}]', 'ダミーの考え：4K で遊びたい人に向けます。'),
      ('sp', 'product', 'ダミー下書き SP 商品ターゲティング', t.l5060, 500, 50, '[]',
       NULL, '[]', NULL, NULL, NULL, NULL, NULL,
       '[{"type":"asin","id":"B0ZBDUMMY9","matchType":"PRODUCT_EXACT","label":"ダミーの他社の商品","source":"competitor","bid":55},{"type":"category","id":"4400099","label":"ダミーのカテゴリ","source":"amazon","bid":null}]', '[]', NULL),
      ('sb', 'manual', 'ダミー下書き SB 動画', t.l5070, 700, 60, '[{"keyword":"ゲーミングpc 動画編集","matchType":"PHRASE","bid":null}]',
       NULL, '[]', 'video', 'DUMMY-BRAND', 'ダミーブランド', 'dummy-video-0001', 'v1', '[]', '[]', NULL),
      ('sd', 'manual', 'ダミー下書き SD オーディエンス', t.l5070, 500, 45, '[]',
       'T00030', '[{"kind":"views_exact","lookback":30}]', NULL, NULL, NULL, NULL, NULL, '[]', '[]', NULL)
    ) AS x(ad_product, targeting, name, listing_id, budget, bid, keywords, tactic, sd_targets, sb_format, brand_id, brand, video, video_version, sp_targets, extra, ai_note)
  RETURNING id, listing_id
)
SELECT count(*) FROM d;
INSERT INTO core.ad_draft_listings (draft_id, listing_id, position)
SELECT id, listing_id, 0 FROM core.ad_campaign_drafts WHERE name LIKE 'ダミー下書き%'
UNION ALL
SELECT d.id, t.l5060, 1 FROM t, core.ad_campaign_drafts d WHERE d.name = 'ダミー下書き SP マニュアル';
UPDATE core.ad_campaign_drafts SET status = 'failed', error = 'ダミー：Amazon の返事がありませんでした', decided_by = t.owner, decided_at = now()
  FROM t WHERE name = 'ダミー下書き SD オーディエンス';

-- ---------- セール（終わったもの・承認待ち） ----------
INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, budget_add, created_by)
SELECT x.name, ARRAY['44000002'], t.midnight + x.from_days * interval '1 day', t.midnight + x.to_days * interval '1 day', 130, x.add, t.owner
  FROM t, (VALUES ('ダミー 終わったセール', -12, -9, 1000), ('ダミー 次のセール', 7, 10, 1500)) AS x(name, from_days, to_days, add);
UPDATE core.ad_sales SET status = 'approved', approved_by = t.owner, approved_at = starts_at - interval '1 day' FROM t WHERE name = 'ダミー 終わったセール';
UPDATE core.ad_sales SET status = 'active', started_at = starts_at WHERE name = 'ダミー 終わったセール';
UPDATE core.ad_sales SET status = 'ended', ended_at = ends_at WHERE name = 'ダミー 終わったセール';

-- ---------- 週1回の診断・Claude の気づき・マニュアルを作る案 ----------
INSERT INTO core.ad_diagnoses (week_start, series_key, series_name, metrics, ad_fixes, page_fixes)
SELECT date_trunc('week', t.today)::date, 'sku:' || t.sku5070, 'ZB-G5070-R7（台帳にない機種）',
       '{"now":{"ctrPct":0.62,"adCvrPct":0.6,"pageCvrPct":1.1,"organicSessions":820,"tacosPct":9.4,"cost":73800,"clicks":900,"sessions":1720,"irrelevantCostPct":12.5,"inBudgetPct":71.0},
         "prev":{"ctrPct":0.58,"adCvrPct":0.7,"pageCvrPct":1.3,"organicSessions":760,"tacosPct":8.1,"cost":70100,"clicks":860,"sessions":1620},"targetTacosPct":8}',
       '["ダミー：関係ない語句の広告費が12.5%あるので、除外を見直します。"]', '["ダミー：ページの成約率が1.3%から1.1%に下がったので、画像を見直します。"]'
  FROM t;
INSERT INTO core.settings (key, value)
SELECT 'ads_ai_overall', jsonb_build_object('items', jsonb_build_array('ダミーの気づき：夜の時間帯に売れています。'), 'at', now())
UNION ALL
SELECT 'ads_manual_needed', jsonb_build_array(jsonb_build_object('seriesKey', 'sku:' || sku5060, 'autoCampaignId', '44000001', 'skuIds', jsonb_build_array(sku5060),
         'terms', jsonb_build_array(jsonb_build_object('term', 'ゲーミングpc rtx5060ti', 'bid', 60)))) FROM t;
COMMIT;
