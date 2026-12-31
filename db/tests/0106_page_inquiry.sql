
-- ---------- 製品のページからのお問い合わせ（0106_page_inquiry） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
WITH c AS (INSERT INTO core.customers (is_corporate) VALUES (false) RETURNING id)
INSERT INTO core.conversations (channel, external_thread_id, customer_id, unit_id) SELECT 'page', 'page:test', c.id, (SELECT min(id) FROM core.units) FROM c;
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id) VALUES ('page', 'page:none')$$, 'だれの・どの個体のことか分からないお問い合わせ');
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id, customer_id, unit_id) SELECT 'page', 'page:test2', customer_id, unit_id FROM core.conversations WHERE external_thread_id = 'page:test'$$, '同じ人・同じ個体の会話を2つ作る');
SELECT pg_temp.check((SELECT status = 'needs_reply' FROM core.conversations WHERE external_thread_id = 'page:test'), 'ページからのお問い合わせは返信待ちで入る');
RESET app.actor_kind;
RESET ROLE;
