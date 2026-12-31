-- ---------- お客様がシリアルを確かめた記録（0116_order_serial_check） ----------
SET ROLE zb_app;
INSERT INTO core.units (mgmt_no, sku_id, status) VALUES ('ZB-2611-1161', 1, 'ready');
INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount, confirmed_at, confirmed_by, carrier) VALUES ('direct', 'LX-1161', now(), 1, now(), 1, 'yamato');
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) SELECT id, 1, 'x', 1, 1 FROM core.orders WHERE external_order_no = 'LX-1161';
INSERT INTO core.order_units (order_id, unit_id, link_method, tracking_no) SELECT o.id, u.id, 'shipping', '1234-5678' FROM core.orders o, core.units u WHERE o.external_order_no = 'LX-1161' AND u.mgmt_no = 'ZB-2611-1161';
CREATE TEMP VIEW sc AS SELECT id FROM core.orders WHERE external_order_no = 'LX-1161';
SELECT pg_temp.expect_error($$UPDATE core.order_units SET customer_confirmed_at = now() WHERE order_id = (SELECT id FROM sc)$$, '発送する前に、お客様が確かめたことにする');
UPDATE core.orders SET status = 'shipped' WHERE id = (SELECT id FROM sc);
UPDATE core.order_units SET customer_confirmed_at = now() WHERE order_id = (SELECT id FROM sc);
SELECT pg_temp.expect_error($$UPDATE core.order_units SET customer_confirmed_at = NULL WHERE order_id = (SELECT id FROM sc)$$, 'お客様が確かめた記録を消す');
SELECT pg_temp.check((SELECT customer_confirmed_at IS NOT NULL FROM core.order_units WHERE order_id = (SELECT id FROM sc)), '発送したあとは、お客様が確かめた記録が残る');
RESET ROLE;
