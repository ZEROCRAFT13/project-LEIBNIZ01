-- ---------- AIゲートウェイ（0045_ai_gateway） ----------
SET ROLE zb_app;
INSERT INTO core.ai_workers (name, token_sha256, created_by)
VALUES ('zc-llm01', repeat('a', 64), (SELECT id FROM core.users WHERE email = 'owner@example.jp'));
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ai_workers (name, token_sha256, created_by) VALUES ('zc-llm02', 'plain-token', (SELECT id FROM core.users WHERE email = 'owner@example.jp'))$$,
  '合言葉をそのまま入れる（ハッシュでない）');
INSERT INTO core.ai_local_model (model, digest, pinned_by)
VALUES ('gemma4:12b-it-q4_K_M', 'abcdef012345', (SELECT id FROM core.users WHERE email = 'owner@example.jp'));
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ai_local_model (id, model, digest, pinned_by) VALUES (2, 'x', 'abcdef012345', (SELECT id FROM core.users WHERE email = 'owner@example.jp'))$$,
  'ローカルのモデルを2つ固定する');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id) VALUES ('anything', 'local', 'x', 1)$$,
  '決まっていない種類の仕事');
INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id) VALUES ('ping', 'local', 'ping', 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.claim_ai_job('zc-llm01')), 'worker が仕事を1件取る');
INSERT INTO core.ai_calls (route, model, model_version, purpose, contains_pii, status)
VALUES ('local', 'gemma4:12b-it-q4_K_M', 'abcdef012345', 'ping', false, 'ok');
SELECT pg_temp.expect_error($$UPDATE core.ai_calls SET status = 'error'$$, 'AI の呼び出しの記録を書き換える');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ai_calls (route, model, model_version, purpose, contains_pii, status) VALUES ('claude', 'x', 'x', 'x', true, 'ok')$$,
  '個人情報を伏せずに Claude に送った記録');
RESET ROLE;

