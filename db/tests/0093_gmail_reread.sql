
-- ---------- 仕入れのメールの読み直し（0093_gmail_reread） ----------
SET ROLE zb_app;
SELECT pg_temp.check((SELECT count(*) > 0 AND bool_and(reader = 1) FROM core.gmail_messages), '前からあるメールの記録は、前の読み方（1）で読んだことになる');
UPDATE core.gmail_messages SET reader = 2 WHERE message_id = '18c2f0a1b2c3d4e5';
SELECT pg_temp.check((SELECT reader = 2 FROM core.gmail_messages WHERE message_id = '18c2f0a1b2c3d4e5'), '読み直したら、アプリの役割で読み方の版を上げられる');
SELECT pg_temp.expect_error($$UPDATE core.gmail_messages SET reader = 0 WHERE message_id = '18c2f0a1b2c3d4e5'$$, '読み方の版を 0 にする');
RESET ROLE;
