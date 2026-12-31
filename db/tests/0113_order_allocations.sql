-- ---------- 引き当てと部品の確保（0113_order_allocations） ----------
SET ROLE zb_app;
INSERT INTO core.part_models (category, maker, model_no, name) VALUES ('gpu', 'T', 'HOLD-GPU', '確保テスト');
INSERT INTO core.sku_slot_options (slot_id, part_model_id)
SELECT s.id, m.id FROM core.sku_slots s, core.part_models m WHERE s.sku_id = 1 AND s.slot = 'GPU' AND m.model_no = 'HOLD-GPU';
INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax)
SELECT id, s, 1 FROM core.part_models, (VALUES ('HOLD-1'), ('HOLD-2')) v(s) WHERE model_no = 'HOLD-GPU';
INSERT INTO core.units (mgmt_no, sku_id, status) VALUES ('ZB-2611-1131', 1, 'planned'), ('ZB-2611-1132', 1, 'planned'), ('ZB-2611-1133', 2, 'planned');
INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('direct', 'LX-1131', now(), 1);
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) SELECT id, 1, 'x', 1, 1 FROM core.orders WHERE external_order_no = 'LX-1131';
CREATE TEMP VIEW al AS SELECT (SELECT id FROM core.orders WHERE external_order_no = 'LX-1131') AS o, id AS u, mgmt_no FROM core.units;
SELECT pg_temp.expect_error($$INSERT INTO core.order_allocations (order_id, unit_id, allocated_by) SELECT o, u, 1 FROM al WHERE mgmt_no = 'ZB-2611-1131'$$, '確定していない直販の注文に引き当てる');
UPDATE core.orders SET confirmed_at = now(), confirmed_by = 1 WHERE external_order_no = 'LX-1131';
SELECT pg_temp.expect_error($$INSERT INTO core.order_allocations (order_id, unit_id, allocated_by) SELECT o, u, 1 FROM al WHERE mgmt_no = 'ZB-2611-1133'$$, '注文とちがう機種を引き当てる');
INSERT INTO core.order_allocations (order_id, unit_id, allocated_by) SELECT o, u, 1 FROM al WHERE mgmt_no = 'ZB-2611-1131';
INSERT INTO core.part_holds (allocation_id, slot, part_model_id, qty)
SELECT a.id, 'GPU', m.id, 1 FROM core.order_allocations a JOIN al ON al.u = a.unit_id AND al.mgmt_no = 'ZB-2611-1131', core.part_models m WHERE m.model_no = 'HOLD-GPU';
SELECT pg_temp.expect_error($$INSERT INTO core.order_allocations (order_id, unit_id, allocated_by) SELECT o, u, 1 FROM al WHERE mgmt_no = 'ZB-2611-1132'$$, '注文の台数を超えて引き当てる');
INSERT INTO core.unit_parts (unit_id, part_item_id, slot) SELECT u, p.id, 'GPU' FROM al, core.part_items p WHERE mgmt_no = 'ZB-2611-1132' AND serial_no = 'HOLD-1';
UPDATE core.unit_parts SET removed_at = now(), remove_reason = 'x' WHERE part_item_id = (SELECT id FROM core.part_items WHERE serial_no = 'HOLD-1');
UPDATE core.part_items SET status = 'scrapped' WHERE serial_no = 'HOLD-1';
SELECT pg_temp.expect_error($$INSERT INTO core.unit_parts (unit_id, part_item_id, slot) SELECT u, p.id, 'GPU' FROM al, core.part_items p WHERE mgmt_no = 'ZB-2611-1132' AND serial_no = 'HOLD-2'$$, '確保してある最後の1個を、別の個体に付ける');
SELECT pg_temp.expect_error($$UPDATE core.part_items SET asset_class = 'internal_use' WHERE serial_no = 'HOLD-2'$$, '確保してある最後の1個を、自社用に回す');
INSERT INTO core.unit_parts (unit_id, part_item_id, slot) SELECT u, p.id, 'GPU' FROM al, core.part_items p WHERE mgmt_no = 'ZB-2611-1131' AND serial_no = 'HOLD-2';
SELECT pg_temp.check((SELECT count(*) = 0 FROM core.v_part_holds h JOIN al ON al.u = h.unit_id AND al.mgmt_no = 'ZB-2611-1131'), '引き当てた1台に部品が付くと、確保は終わる');
UPDATE core.units SET status = 'ready' WHERE mgmt_no = 'ZB-2611-1131';
INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('amazon', '250-0000000-0001131', now(), 1);
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) SELECT id, 1, 'x', 1, 1 FROM core.orders WHERE external_order_no = '250-0000000-0001131';
SELECT pg_temp.expect_error($$INSERT INTO core.order_units (order_id, unit_id, link_method) SELECT o.id, u, 'shipping' FROM al, core.orders o WHERE mgmt_no = 'ZB-2611-1131' AND o.external_order_no = '250-0000000-0001131'$$, '引き当てた1台を、別の注文で出荷する');
SELECT pg_temp.expect_error($$UPDATE core.order_allocations SET released_at = now()$$, '理由なしで引き当てを外す');
INSERT INTO core.units (mgmt_no, sku_id, status) VALUES ('ZB-2611-1134', 1, 'planned');
INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax) SELECT id, 'HOLD-3', 1 FROM core.part_models WHERE model_no = 'HOLD-GPU';
INSERT INTO core.order_allocations (order_id, unit_id, allocated_by) SELECT o.id, u, 1 FROM al, core.orders o WHERE mgmt_no = 'ZB-2611-1134' AND o.external_order_no = '250-0000000-0001131';
INSERT INTO core.part_holds (allocation_id, slot, part_model_id, qty)
SELECT a.id, 'GPU', m.id, 1 FROM core.order_allocations a JOIN al ON al.u = a.unit_id AND al.mgmt_no = 'ZB-2611-1134', core.part_models m WHERE m.model_no = 'HOLD-GPU';
UPDATE core.orders SET status = 'cancelled', cancel_reason = 'x' WHERE external_order_no = '250-0000000-0001131';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.order_allocations a JOIN al ON al.u = a.unit_id AND al.mgmt_no = 'ZB-2611-1134' WHERE release_reason = '注文の取り消し'), '注文を取り消すと、引き当ても終わる');
SELECT pg_temp.check((SELECT count(*) = 0 FROM core.v_part_holds h JOIN al ON al.u = h.unit_id AND al.mgmt_no = 'ZB-2611-1134'), '注文を取り消すと、部品の確保も終わる');
RESET ROLE;
