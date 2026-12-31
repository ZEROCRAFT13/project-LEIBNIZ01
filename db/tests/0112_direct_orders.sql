-- ---------- 直販の注文（0112_direct_orders） ----------
SET ROLE zb_app;
SELECT pg_temp.expect_error($$INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('direct', '山田様 1', now(), 1)$$, '直販の注文番号に使えない文字');
INSERT INTO core.units (mgmt_no, sku_id, status, assembled_by, inspected_by) VALUES ('ZB-2611-1121', 1, 'ready', 2, 1);
INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('direct', 'LX-1121', now(), 349800);
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) SELECT id, 1, 'x', 1, 349800 FROM core.orders WHERE external_order_no = 'LX-1121';
INSERT INTO core.order_units (order_id, unit_id, link_method, tracking_no)
SELECT o.id, u.id, 'shipping', '1111-2222-1121' FROM core.orders o, core.units u WHERE o.external_order_no = 'LX-1121' AND u.mgmt_no = 'ZB-2611-1121';
SELECT pg_temp.expect_error($$UPDATE core.orders SET status = 'shipped', carrier = 'yamato' WHERE external_order_no = 'LX-1121'$$, '確定していない直販の注文を発送する');
SELECT pg_temp.expect_error($$UPDATE core.orders SET confirmed_at = now() WHERE external_order_no = 'LX-1121'$$, 'だれが確定したか分からない確定');
UPDATE core.orders SET confirmed_at = now(), confirmed_by = 1 WHERE external_order_no = 'LX-1121';
SELECT pg_temp.expect_error($$UPDATE core.orders SET confirmed_at = NULL, confirmed_by = NULL WHERE external_order_no = 'LX-1121'$$, '確定を取り消す');
SELECT pg_temp.expect_error($$UPDATE core.orders SET status = 'shipped' WHERE external_order_no = 'LX-1121'$$, '運送会社なしで直販を発送する');
UPDATE core.orders SET status = 'shipped', carrier = 'yamato' WHERE external_order_no = 'LX-1121';
SELECT pg_temp.check((SELECT status = 'shipped' AND ship_destination = 'customer' FROM core.units WHERE mgmt_no = 'ZB-2611-1121'), '直販も、発送すると個体がお客様へ出荷済みになる');
INSERT INTO core.order_mails (order_id, kind, approved_by) SELECT id, 'confirmed', 1 FROM core.orders WHERE external_order_no = 'LX-1121';
UPDATE core.order_mails SET finished_at = now(), ok = true;
SELECT pg_temp.expect_error($$UPDATE core.order_mails SET ok = false$$, '終わったメールの記録を変える');
SELECT pg_temp.expect_error($$SELECT * FROM pii.order_contacts$$, 'アプリ本体が注文とお客様の結びつきを読む');
RESET ROLE;
