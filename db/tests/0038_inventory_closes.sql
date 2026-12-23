-- ---------- 在庫の評価の月の締め（0038_inventory_closes） ----------
SET ROLE zb_app;
INSERT INTO core.inventory_closes (month, values, closed_by_kind) VALUES ('2026-10-01', '{"parts": 100}', 'system');
SELECT pg_temp.expect_error($$INSERT INTO core.inventory_closes (month, values, closed_by_kind) VALUES ('2026-10-01', '{}', 'system')$$, '同じ月を2回締める');
SELECT pg_temp.expect_error($$INSERT INTO core.inventory_closes (month, values, closed_by_kind) VALUES ('2026-11-15', '{}', 'system')$$, '月の途中の日で締める');
SELECT pg_temp.expect_error($$UPDATE core.inventory_closes SET values = '{"parts": 1}' WHERE month = '2026-10-01'$$, '締めた月の評価を変える');
SELECT pg_temp.expect_error($$DELETE FROM core.inventory_closes WHERE month = '2026-10-01'$$, '締めた月を消す');
RESET ROLE;

