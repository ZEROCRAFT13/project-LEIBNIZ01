-- ---------- 前の月の末にあった部品の印（0104_manual_stock_held_from） ----------
SET ROLE zb_app;
SET app.actor_user_id = '1';
SET app.actor_kind = 'user';
SELECT pg_temp.expect_error($$INSERT INTO core.manual_stock_entries (part_model_id, qty, unit_cost, cost_source, reason, created_by, held_from_month) VALUES (3, 1, 500, 'manual', 'old_parts', 1, date_trunc('month', now() AT TIME ZONE 'Asia/Tokyo'))$$, '終わっていない月の末にあったことにする');
SELECT pg_temp.expect_error($$INSERT INTO core.manual_stock_entries (part_model_id, qty, unit_cost, cost_source, reason, created_by, held_from_month) VALUES (3, 1, 500, 'manual', 'old_parts', 1, '2026-10-15')$$, '月の途中の日を月の印にする');
INSERT INTO core.manual_stock_entries (part_model_id, qty, unit_cost, cost_source, reason, note, created_by, held_from_month) VALUES (3, 1, 500, 'manual', 'old_parts', 'DBテスト 月末', 1, '2026-10-01');
SELECT pg_temp.check((SELECT held_from_month = '2026-10-01' FROM core.manual_stock_entries WHERE note = 'DBテスト 月末'), '終わった月の末にあったことを残せる');
SELECT pg_temp.expect_error($$UPDATE core.manual_stock_entries SET held_from_month = NULL WHERE note = 'DBテスト 月末'$$, 'あとから印を書き換える');
RESET app.actor_kind;
RESET app.actor_user_id;
RESET ROLE;
