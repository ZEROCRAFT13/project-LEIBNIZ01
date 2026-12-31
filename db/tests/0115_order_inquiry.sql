-- ---------- 注文のページからのお問い合わせ（0115_order_inquiry） ----------
SET ROLE zb_pii;
INSERT INTO core.customers (is_corporate) VALUES (false);
CREATE TEMP VIEW oi AS SELECT (SELECT max(id) FROM core.customers) AS c, (SELECT id FROM core.orders WHERE external_order_no = 'LX-1141') AS o;
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id, customer_id) SELECT 'page', 'x:1', c FROM oi$$, '個体も注文もない、ページの会話');
INSERT INTO core.conversations (channel, external_thread_id, customer_id, order_id) SELECT 'page', 'order:1', c, o FROM oi;
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id, customer_id, order_id) SELECT 'page', 'order:2', c, o FROM oi$$, '同じ注文の会話を2つ作る');
SELECT pg_temp.expect_error($$INSERT INTO pii.customer_codes (email_hash, code_hash, expires_at) VALUES (decode(repeat('ab', 32), 'hex'), decode(repeat('cd', 32), 'hex'), now() + interval '10 minutes')$$, 'どこから頼んだか分からない確認コード');
INSERT INTO pii.customer_codes (email_hash, order_id, code_hash, expires_at) SELECT decode(repeat('ab', 32), 'hex'), o, decode(repeat('cd', 32), 'hex'), now() + interval '10 minutes' FROM oi;
SELECT pg_temp.check((SELECT count(*) = 1 FROM pii.customer_codes WHERE order_id = (SELECT o FROM oi)), '注文のページから確認コードを頼める');
RESET ROLE;
