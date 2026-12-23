-- ---------- ローカルLLMが読んだ発送の知らせ（0049_mail_event_by_ai） ----------
SET ROLE zb_app;
INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at, by_ai)
VALUES ('18c2f0a1b2c3d4f9', 'sofmap', 'ソフマップ', '12345678', 'shipped', 'sagawa', '333344445555', now(), true);
SELECT pg_temp.check((SELECT by_ai FROM core.purchase_mail_events WHERE tracking_no = '333344445555'), 'ローカルLLMが読んだ知らせに印が付く');
SELECT pg_temp.check((SELECT bool_and(NOT by_ai) FROM core.purchase_mail_events WHERE tracking_no <> '333344445555' OR tracking_no IS NULL), '決まった形で読んだ知らせは印なし');
RESET ROLE;

