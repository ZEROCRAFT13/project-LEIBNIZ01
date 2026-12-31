
-- ---------- 修理の受付から返送まで（0110_repair_flow） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.units (mgmt_no, sku_id, status) SELECT 'ZB-2612-9110', min(id), 'planned' FROM core.skus;
CREATE TEMP VIEW t110 AS SELECT * FROM core.repair_tickets WHERE unit_id = (SELECT id FROM core.units WHERE mgmt_no = 'ZB-2612-9110');
INSERT INTO core.repair_tickets (unit_id, symptom) SELECT id, '電源が入らない' FROM core.units WHERE mgmt_no = 'ZB-2612-9110';
SELECT pg_temp.check((SELECT status = 'received' AND coverage IS NULL FROM t110), '無償か有償かは、受付のときは決めない');
SELECT pg_temp.expect_error($$INSERT INTO core.repair_tickets (unit_id, symptom) SELECT id, '2件目' FROM core.units WHERE mgmt_no = 'ZB-2612-9110'$$, '同じ個体の修理を同時に2件');
SELECT pg_temp.expect_error($$UPDATE t110 SET status = 'awaiting_arrival'$$, '無償か有償かを決めずに受け付ける');
UPDATE t110 SET status = 'awaiting_arrival', coverage = 'paid';
SELECT pg_temp.expect_error($$UPDATE t110 SET status = 'awaiting_reply'$$, '金額のない有償の見積');
UPDATE t110 SET status = 'awaiting_reply', estimate_amount = 11000;
SELECT pg_temp.expect_error($$UPDATE t110 SET status = 'repairing'$$, '同意も入金もない有償の修理');
UPDATE t110 SET estimate_approved_at = now();
SELECT pg_temp.expect_error($$UPDATE t110 SET status = 'repairing'$$, '入金を確かめていない有償の修理');
SELECT pg_temp.expect_error($$UPDATE t110 SET estimate_declined_at = now()$$, '同意と断りの両方');
UPDATE t110 SET status = 'repairing', payment_confirmed_at = now();
SELECT pg_temp.expect_error($$UPDATE t110 SET repaired_by = 1, inspected_by = 1$$, '修理した人が検品する');
UPDATE t110 SET status = 'returned', returned_at = now();
INSERT INTO core.repair_tickets (unit_id, symptom) SELECT id, '返送のあとの2件目' FROM core.units WHERE mgmt_no = 'ZB-2612-9110';
SELECT pg_temp.check((SELECT count(*) = 2 FROM t110), '返送が終われば、次の修理を受けられる');
RESET app.actor_kind;
RESET ROLE;
DROP VIEW t110;
