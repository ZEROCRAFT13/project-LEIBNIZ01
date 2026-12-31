
-- ---------- 修理で交換した部品（0114_repair_parts） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$UPDATE core.unit_parts SET removed_in_repair = (SELECT min(id) FROM core.repair_tickets) WHERE id = (SELECT min(id) FROM core.unit_parts WHERE removed_at IS NULL)$$, '外していない部品を、修理で外したことにする');
SELECT pg_temp.check((SELECT count(*) FROM core.v_unit_sale_parts) = (SELECT count(*) FROM core.unit_parts WHERE removed_at IS NULL), '修理をしていなければ、いま付いている部品と同じ');
RESET app.actor_kind;
RESET ROLE;
