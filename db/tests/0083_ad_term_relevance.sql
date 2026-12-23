-- ---------- 検索語句の関連性の仕分け（0083_ad_term_relevance） ----------
SET ROLE zb_app;
SET app.actor_kind = 'ai';
INSERT INTO core.ad_term_relevance (series_key, term_norm, verdict, reason) VALUES ('sku:9001', 'ps5 コントローラー', 'unrelated', 'ゲーム機の周辺機器');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_term_relevance (series_key, term_norm, verdict) VALUES ('sku:9001', 'ps5 コントローラー', 'related')$$, '同じシリーズの同じ語句を二度仕分ける');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_term_relevance (series_key, term_norm, verdict) VALUES ('sku:9001', 'x', 'maybe')$$, '決まっていない仕分け');
SELECT pg_temp.expect_error($$UPDATE core.ad_term_relevance SET verdict = 'related' WHERE series_key = 'sku:9001'$$, '仕分けを書き換える');
RESET app.actor_kind;
RESET ROLE;

