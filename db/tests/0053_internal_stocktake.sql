-- ---------- 自社用の部品の棚卸（0053_internal_stocktake） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.internal_stocktakes (started_by) SELECT id FROM core.users WHERE email = 'owner@example.jp';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.internal_stocktakes (started_by) SELECT id FROM core.users WHERE email = 'owner@example.jp'$$,
  '棚卸を同時に2つ始める');
SELECT pg_temp.expect_error(
  $$UPDATE core.internal_stocktakes SET closed_at = now(), closed_by = started_by, expected = 3, found = 1, missing = 1$$,
  '棚卸の数が合わない（使っている数 ≠ 見つかった数＋見つからない数）');
SELECT pg_temp.expect_error($$DELETE FROM core.internal_stocktake_scans$$, '棚卸で読んだ記録を消す');
RESET app.actor_kind;
RESET ROLE;

