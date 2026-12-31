-- ---------- 出荷前の自動検査（0108_benchmark_runs） ----------
SET ROLE zb_app;
SET app.actor_kind = 'user';
SET app.actor_user_id = '1';
INSERT INTO core.units (mgmt_no, sku_id, status, assembled_by, assembled_at) VALUES
  ('ZB-2611-0951', 1, 'inspecting', 2, now() - interval '1 hour'),
  ('ZB-2611-0952', 1, 'inspecting', 2, now() - interval '1 hour'),
  ('ZB-2611-0953', 1, 'assembling', 2, NULL);
CREATE TEMP VIEW bench_unit AS SELECT id FROM core.units WHERE mgmt_no = 'ZB-2611-0951';
CREATE TEMP VIEW bench_run AS SELECT max(id) AS id FROM core.benchmark_runs WHERE unit_id = (SELECT id FROM bench_unit);
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at)
  SELECT id, 1, repeat('0', 64), now() + interval '15 min' FROM core.units WHERE mgmt_no = 'ZB-2611-0953'$$, '組立中の個体の自動検査を始める');
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at)
  SELECT id, 2, repeat('0', 64), now() + interval '15 min' FROM bench_unit$$, '組み立てた本人が自動検査を始める');
INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at) SELECT id, 1, repeat('1', 64), now() + interval '15 min' FROM bench_unit;
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at)
  SELECT id, 1, repeat('2', 64), now() + interval '15 min' FROM bench_unit$$, '1台に終わっていない検査を2つ');
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_results (run_id, metric, value) SELECT id, 'cpu_max_c', 70 FROM bench_run$$, 'PC につながる前に結果を足す');
SELECT pg_temp.expect_error($$UPDATE core.benchmark_runs SET finished_at = now() WHERE id = (SELECT id FROM bench_run)$$, 'PC につながる前に終わりにする');
UPDATE core.benchmark_runs SET token_sha256 = repeat('3', 64), token_expires_at = now() + interval '12 hours', claimed_at = now(), app_version = '1.0.0'
 WHERE id = (SELECT id FROM bench_run);
SELECT pg_temp.expect_error($$UPDATE core.benchmark_runs SET token_sha256 = repeat('4', 64) WHERE id = (SELECT id FROM bench_run)$$, '鍵を差し替える');
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_results (run_id, metric) SELECT id, 'cpu_max_c' FROM bench_run$$, '値も、測れなかった理由もない結果');
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_results (run_id, metric, value, error) SELECT id, 'cpu_max_c', 1, 'x' FROM bench_run$$, '値と、測れなかった理由の両方がある結果');
INSERT INTO core.benchmark_results (run_id, metric, value, error) SELECT id, 'cpu_max_c', 81.5, NULL FROM bench_run UNION ALL SELECT id, 'gpu_max_c', NULL, '読めない' FROM bench_run;
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_results (run_id, metric, value) SELECT id, 'cpu_max_c', 70 FROM bench_run$$, '同じ項目を2回');
SELECT pg_temp.expect_error($$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, note, next_action, benchmark_run_id)
  SELECT u.id, 1, 'software', 'fail', 'x', 'retry', r.id FROM bench_unit u, bench_run r$$, '終わっていない自動検査で合否を決める');
UPDATE core.benchmark_runs SET finished_at = now() WHERE id = (SELECT id FROM bench_run);
SELECT pg_temp.expect_error($$UPDATE core.benchmark_runs SET part_warnings = '{x}' WHERE id = (SELECT id FROM bench_run)$$, '終わった自動検査を直す');
SELECT pg_temp.expect_error($$INSERT INTO core.benchmark_results (run_id, metric, value) SELECT id, 'cinebench_multi', 1 FROM bench_run$$, '終わった自動検査に結果を足す');
SELECT pg_temp.expect_error($$UPDATE core.benchmark_results SET value = 1$$, 'アプリ本体が自動検査の結果を直す');
SELECT pg_temp.expect_error($$DELETE FROM core.benchmark_runs$$, 'アプリ本体が自動検査の記録を消す');

-- 合否の記録とのつながり
INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by)
SELECT id, 'assembled', 'wiring', 'local:cc/' || repeat('c', 64) || '.jpg', repeat('c', 64), 'image/jpeg', 100, 1 FROM core.units WHERE mgmt_no IN ('ZB-2611-0951', 'ZB-2611-0952');
SELECT pg_temp.expect_error($$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, benchmark_run_id)
  SELECT u.id, 1, 'assembled', 'pass', r.id FROM bench_unit u, bench_run r$$, '①に自動検査をひもづける');
INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'assembled', 'pass' FROM core.units WHERE mgmt_no IN ('ZB-2611-0951', 'ZB-2611-0952');
SELECT pg_temp.expect_error($$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c, benchmark_run_id)
  SELECT u.id, 1, 'software', 'pass', 60, 70, r.id FROM core.units u, bench_run r WHERE u.mgmt_no = 'ZB-2611-0952'$$, 'ほかの個体の自動検査で合否を決める');
INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c, benchmark_run_id)
SELECT u.id, 1, 'software', 'pass', 60, 81.5, r.id FROM bench_unit u, bench_run r;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.inspections WHERE benchmark_run_id = (SELECT id FROM bench_run)), '自動検査の結果で②に合格した');

-- 組立に戻したあとは、前の結果を使えない・取り消した検査は動かせない
INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at, token_sha256, token_expires_at, claimed_at, app_version)
SELECT id, 1, repeat('5', 64), now() + interval '15 min', repeat('6', 64), now() + interval '12 hours', now(), '1.0.0' FROM core.units WHERE mgmt_no = 'ZB-2611-0952';
UPDATE core.benchmark_runs SET finished_at = now() WHERE code_sha256 = repeat('5', 64);
UPDATE core.units SET assembled_at = now() + interval '1 second' WHERE mgmt_no = 'ZB-2611-0952';
SELECT pg_temp.expect_error($$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, note, next_action, benchmark_run_id)
  SELECT unit_id, 1, 'software', 'fail', 'x', 'retry', id FROM core.benchmark_runs WHERE code_sha256 = repeat('5', 64)$$, '組立に戻す前の自動検査で合否を決める');
INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at) SELECT id, 1, repeat('7', 64), now() + interval '15 min' FROM core.units WHERE mgmt_no = 'ZB-2611-0952';
UPDATE core.benchmark_runs SET canceled_at = now() WHERE code_sha256 = repeat('7', 64);
SELECT pg_temp.expect_error($$UPDATE core.benchmark_runs SET canceled_at = NULL WHERE code_sha256 = repeat('7', 64)$$, '取り消した検査を戻す');
RESET app.actor_kind;
RESET app.actor_user_id;
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM core.benchmark_results$$, '管理者が自動検査の結果を消す');
