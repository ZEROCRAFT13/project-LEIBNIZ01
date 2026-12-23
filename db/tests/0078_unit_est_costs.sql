-- ---------- 見込み原価を固める（0078_unit_est_costs） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.unit_est_costs (unit_id, sku_id, est_cost_ex, lines)
SELECT u.id, u.sku_id, 120000, '[]' FROM core.units u WHERE NOT EXISTS (SELECT 1 FROM core.unit_est_costs e WHERE e.unit_id = u.id) ORDER BY u.id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) >= 1 FROM core.unit_est_costs), '個体の見込み原価を残せる');
SELECT pg_temp.expect_error($$UPDATE core.unit_est_costs SET est_cost_ex = 1$$, '固めた見込み原価を書き換える');
SELECT pg_temp.expect_error($$DELETE FROM core.unit_est_costs$$, '固めた見込み原価を消す');
SELECT pg_temp.expect_error($$INSERT INTO core.unit_est_costs (unit_id, sku_id, est_cost_ex, lines) SELECT id, sku_id, -1, '[]' FROM core.units ORDER BY id DESC LIMIT 1$$, '見込み原価がマイナス');
RESET app.actor_kind;
RESET ROLE;

