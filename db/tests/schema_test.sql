-- =====================================================================
-- db/migrations のすべてを流したあとの動作確認
-- 空のデータベースにマイグレーションを番号順に流したあと、管理者（postgres）で実行する。
-- 失敗するはずの操作は expect_error で包み、本当に止まることを確かめる。
-- 最後に「ALL TESTS PASSED」と出れば成功。
-- =====================================================================
\set ON_ERROR_STOP 1
\pset format unaligned
\pset tuples_only on

CREATE OR REPLACE FUNCTION pg_temp.expect_error(p_sql text, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    RAISE NOTICE 'OK（止まった）: % → %', p_label, SQLERRM;
    RETURN;
  END;
  RAISE EXCEPTION 'NG: % が止まらなかった', p_label;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.check(p_ok boolean, p_label text) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  IF p_ok IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'NG: %', p_label;
  END IF;
  RAISE NOTICE 'OK: %', p_label;
END $$;

-- ---------- 準備（管理者として） ----------
INSERT INTO core.users (email, display_name, kind) VALUES
  ('owner@example.jp', '代表', 'owner'),
  ('sato@example.jp',  '佐藤（バイト）', 'part_time');
INSERT INTO core.role_assignments (role_code, user_id)
SELECT code, 1 FROM core.roles WHERE code <> 'assembler';
INSERT INTO core.role_assignments (role_code, user_id) VALUES ('assembler', 2);

INSERT INTO core.part_models (category, maker, model_no, name, keep_box) VALUES
  ('cpu',    'AMD',    '100-100001404WOF', 'Ryzen 7 9700X',          false),
  ('gpu',    'MakerA', 'RTX5070-A12G',     'GeForce RTX 5070 (A)',   true),
  ('gpu',    'MakerB', 'RTX5070-B12G',     'GeForce RTX 5070 (B)',   true),
  ('gpu',    'MakerA', 'RTX5060-A8G',      'GeForce RTX 5060 (A)',   true),
  ('memory', 'MakerM', 'DDR5-5600-16x2',   'DDR5-5600 32GB',         true);

INSERT INTO core.skus (code, name, list_price) VALUES
  ('ZB-G5070-R7', 'ゲーミングPC 5070/R7', 349800),
  ('ZB-G5060-R5', 'ゲーミングPC 5060/R5', 239800);

INSERT INTO core.sku_slots (sku_id, slot, category, sort_order) VALUES
  (1, 'CPU', 'cpu', 1), (1, 'GPU', 'gpu', 2), (1, 'MEMORY', 'memory', 3);
INSERT INTO core.sku_slot_options (slot_id, part_model_id) VALUES
  (1, 1), (2, 2), (2, 3), (3, 5);

INSERT INTO core.suppliers (name, kind, invoice_reg_no) VALUES ('テストショップ', 'shop', 'T1234567890123');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.suppliers (name, invoice_reg_no) VALUES ('番号まちがい', 'T123')$$,
  'インボイス登録番号の形式チェック');

INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-1', '2026-10-01', 300000, 27272, 'card');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax) VALUES
  (1, 1, 'Ryzen 7 9700X', 1, 52800, 4800),
  (1, 2, 'RTX 5070 A',    2, 98780, 8980),
  (1, 4, 'RTX 5060 A',    1, 54780, 4980);
INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax, box_kept, box_location) VALUES
  (1, 1, 'CPU-001', 48000, 4800, false, NULL),
  (2, 2, 'GPU-A-001', 89800, 8980, true, 'B-07'),
  (4, 3, 'GPU-60-001', 49800, 4980, true, 'B-08'),
  (2, 2, 'GPU-A-002', 89800, 8980, true, 'B-09');

SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, box_kept) VALUES (2, 'X', 1, true)$$,
  '元箱を保管するなら棚番が必要');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax) VALUES (2, 'GPU-A-001', 1)$$,
  '同じ型番・同じシリアルの二重登録');

-- ---------- ここからアプリ（zb_app）として ----------
SET ROLE zb_app;
SET app.actor_kind = 'user';
SET app.actor_user_id = '2';

INSERT INTO core.units (sku_id, assembled_by) VALUES (1, 2), (1, 2), (2, 2);
SELECT pg_temp.check(
  (SELECT array_agg(mgmt_no ORDER BY id) FROM core.units)
    = ARRAY['ZB-' || to_char(core.today_jst(),'YYMM') || '-0001',
            'ZB-' || to_char(core.today_jst(),'YYMM') || '-0002',
            'ZB-' || to_char(core.today_jst(),'YYMM') || '-0003'],
  '管理番号が年月ごとの連番で発行される');
SELECT pg_temp.check(
  (SELECT bool_and(length(qr_token) >= 24) AND count(DISTINCT qr_token) = 3 FROM core.units),
  'QRトークンが個体ごとに別の値で発行される');

-- 組立: 構成表どおりなら通り、部品は「取付済み」になる
INSERT INTO core.unit_parts (unit_id, part_item_id, slot, installed_by) VALUES (1, 1, 'CPU', 2), (1, 2, 'GPU', 2);
SELECT pg_temp.check(
  (SELECT bool_and(status = 'installed') FROM core.part_items WHERE id IN (1, 2)),
  '取り付けた部品の状態が installed になる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.unit_parts (unit_id, part_item_id, slot, installed_by) VALUES (2, 3, 'GPU', 2)$$,
  '構成表にない型番（RTX 5060）を 5070 機に取り付け');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.unit_parts (unit_id, part_item_id, slot, installed_by) VALUES (2, 2, 'GPU', 2)$$,
  '別の個体に取付済みの部品を二重に取り付け');
INSERT INTO core.unit_parts (unit_id, part_item_id, slot, installed_by, override_reason)
VALUES (2, 3, 'GPU', 2, '検証用に一時的に取り付け');
SELECT pg_temp.check(true, '理由を書けば構成表外の部品も取り付けられる');

-- 修理で部品を外すと在庫に戻る
UPDATE core.unit_parts SET removed_at = now(), removed_by = 1, remove_reason = '検証終了'
 WHERE part_item_id = 3 AND removed_at IS NULL;
SELECT pg_temp.check((SELECT status FROM core.part_items WHERE id = 3) = 'in_stock', '外した部品は in_stock に戻る');

-- 検品は組立と別の人
SELECT pg_temp.expect_error(
  $$UPDATE core.units SET inspected_by = 2, inspected_at = now() WHERE id = 1$$,
  '組立者が自分で検品');
UPDATE core.units SET inspected_by = 1, inspected_at = now(), status = 'at_fba',
                      shipped_at = '2026-10-05', ship_destination = 'fba' WHERE id = 1;
UPDATE core.units SET status = 'at_fba', shipped_at = '2026-10-05', ship_destination = 'fba' WHERE id = 2;

-- FBA注文: 製品登録のときに注文番号で個体と紐づける
INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount)
VALUES ('amazon', '250-0000000-0000001', true, '2026-10-20 10:00+09', 349800);
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) VALUES (1, 1, 'ZB-G5070-R7', 1, 349800);

INSERT INTO core.order_units (order_id, unit_id, link_method) VALUES (1, 1, 'product_registration');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.order_units (order_id, unit_id, link_method) VALUES (1, 2, 'product_registration')$$,
  '1台の注文に2台目の個体を紐づけ');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.order_units (order_id, unit_id, link_method) VALUES (1, 3, 'product_registration')$$,
  '注文と違うSKUの個体を紐づけ');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount) VALUES ('direct', 'D-1', true, now(), 1)$$,
  '直販の注文をFBAにする');

RESET ROLE;
SET ROLE zb_pii;
INSERT INTO core.customers (is_corporate) VALUES (false);
INSERT INTO pii.customer_profiles (customer_id, name_enc, email_enc, email_hash)
VALUES (1, '\x01'::bytea, '\x02'::bytea, '\x03'::bytea);
RESET ROLE;

SET ROLE zb_app;
SELECT pg_temp.check((SELECT customer_no FROM core.customers WHERE id = 1) = 'C-000001', '顧客番号が発行される');
INSERT INTO core.product_registrations (unit_id, customer_id, order_id, verification) VALUES (1, 1, 1, 'verified');
UPDATE core.units SET warranty_months = 24 WHERE id = 1;
SELECT pg_temp.check(
  (SELECT warranty_start = '2026-10-20' AND warranty_end = '2028-10-20' AND registered
     FROM core.v_unit_warranty WHERE unit_id = 1),
  '保証は注文日から起算し、登録で2年になる');
SELECT pg_temp.check(
  (SELECT warranty_start = '2026-10-05' FROM core.v_unit_warranty WHERE unit_id = 2),
  '注文が分からない個体は自社の出荷日から起算');

-- DBの時刻設定が UTC でも、日本時間の深夜の注文は日本の日付で数える（0003）
SET TIME ZONE 'UTC';
INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount)
VALUES ('amazon', '250-0000000-0000002', true, '2026-09-30 01:00+09', 349800);
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price)
SELECT id, 1, 'ZB-G5070-R7', 1, 349800 FROM core.orders WHERE external_order_no = '250-0000000-0000002';
INSERT INTO core.order_units (order_id, unit_id, link_method)
SELECT id, 2, 'support' FROM core.orders WHERE external_order_no = '250-0000000-0000002';
SELECT pg_temp.check(
  (SELECT warranty_start = '2026-09-30' FROM core.v_unit_warranty WHERE unit_id = 2),
  '日本時間 9/30 1:00 の注文は、DBがUTCでも 9/30 起算になる');
SELECT pg_temp.check(core.next_mgmt_no('2026-10-01') LIKE 'ZB-2610-%', '管理番号の年月は渡した日付（日本時間）で決まる');
RESET TIME ZONE;

-- 個人情報はアプリ本体から見えない
SELECT pg_temp.expect_error($$SELECT * FROM pii.customer_profiles$$, 'アプリ本体が個人情報の表を読む');

-- 受信箱: AIの下書きは承認なしに送信済みにできない
INSERT INTO core.conversations (channel, external_thread_id, unit_id, reply_due_at)
VALUES ('amazon', 'thread-1', 1, now() + interval '24 hours');
INSERT INTO core.ai_calls (route, model, model_version, purpose, contains_pii, status)
VALUES ('local', 'local-model', 'sha256:abc', 'amazon_reply_draft', true, 'ok');
INSERT INTO core.messages (conversation_id, direction, author_kind, status) VALUES (1, 'in', 'customer', 'received');
INSERT INTO core.messages (conversation_id, direction, author_kind, status, ai_call_id) VALUES (1, 'out', 'ai_draft', 'draft', 1);
SELECT pg_temp.expect_error(
  $$UPDATE core.messages SET status = 'sent', sent_at = now() WHERE id = 2$$,
  'AIの下書きを承認なしで送信');
UPDATE core.messages SET status = 'sent', approved_by = 1, approved_at = now(), sent_at = now() WHERE id = 2;
SELECT pg_temp.check(true, '承認すれば送信済みにできる');

-- 個人情報を伏せずに Claude へ送った記録は作れない
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ai_calls (route, model, model_version, purpose, contains_pii, masked, status)
    VALUES ('claude', 'claude-opus-5-5', 'claude-opus-5-5', 'test', true, false, 'ok')$$,
  '個人情報を伏せずに Claude へ送信');
INSERT INTO core.ai_calls (route, model, model_version, purpose, contains_pii, masked, status)
VALUES ('claude', 'claude-opus-5-5', 'claude-opus-5-5', 'plan_review', true, true, 'ok');
SELECT pg_temp.check(true, '伏せ字にしていれば Claude へ送れる');

-- タスク: 期限を過ぎて完了するなら理由が必要
INSERT INTO core.tasks (title, role_code, assignee_user_id, source_kind, due_at)
VALUES ('Amazonへ返信', 'support', 1, 'inbox', now() - interval '1 hour'),
       ('納品書を印刷', 'factory_manager', 1, 'manual', now() + interval '1 day');
SELECT pg_temp.check(
  (SELECT array_agg(overdue ORDER BY id) = ARRAY[true, false] FROM core.v_task_board),
  '期限を過ぎた未完了タスクは overdue になる');
SELECT pg_temp.expect_error(
  $$UPDATE core.tasks SET status = 'done', completed_at = now(), completed_by_kind = 'user', completed_by_user_id = 1 WHERE id = 1$$,
  '期限超過のタスクを理由なしで完了');
UPDATE core.tasks SET status = 'done', completed_at = now(), completed_by_kind = 'user',
                      completed_by_user_id = 1, delay_reason = '集荷の対応で遅れた' WHERE id = 1;
INSERT INTO core.task_events (task_id, actor_kind, actor_user_id, event) VALUES (1, 'user', 1, 'completed');
SELECT pg_temp.expect_error($$UPDATE core.task_events SET event = 'x'$$, 'タスクの記録を書き換え');

-- 記帳（core.deals）の確かめは、0035 で core.freee_deals に作り直したので末尾へ移した

-- ローカルLLMが仕事を取る: 優先度の高いものから、二重に取られない
INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, priority) VALUES
  ('read_receipt', 'local', 'document', 1, 0),
  ('draft_reply',  'local', 'conversation', 1, 10);
SELECT pg_temp.check((SELECT kind FROM core.claim_ai_job('gpu-1')) = 'draft_reply', '優先度の高い仕事から取る');
SELECT pg_temp.check((SELECT kind FROM core.claim_ai_job('gpu-1')) = 'read_receipt', '次は残りの仕事を取る');
SELECT pg_temp.check((SELECT count(*) FROM core.claim_ai_job('gpu-1')) = 0, '取られた仕事は二重に取られない');

-- FBA在庫の残り日数と組立開始の期限
INSERT INTO core.fba_inventory_snapshots (captured_at, sku_id, fulfillable, inbound) VALUES (now(), 1, 2, 0);
INSERT INTO core.sku_daily_metrics (metric_date, sku_id, channel, units_ordered)
SELECT core.today_jst() - g, 1, 'amazon', CASE WHEN g % 7 = 0 THEN 0 ELSE 1 END
FROM generate_series(0, 13) AS g;
SELECT pg_temp.check(
  (SELECT per_day = 0.86 AND days_left = 2.3 AND start_assembly_by = core.today_jst() + 2 - 10
     FROM core.v_fba_runway WHERE sku_code = 'ZB-G5070-R7'),
  'FBA在庫: 1日0.86台、残り2.3日、組立開始の期限は8日前（すでに遅れ。組立から受領まで10日：0022）');

RESET ROLE;

-- ---------- 監査ログ ----------
SELECT pg_temp.check(
  (SELECT count(*) > 30 FROM audit.log),
  '操作が監査ログに残っている');
SELECT pg_temp.check(
  (SELECT actor_kind = 'user' AND actor_user_id = 2 FROM audit.log
    WHERE table_name = 'core.unit_parts' AND action = 'INSERT' ORDER BY id LIMIT 1),
  '誰が操作したかが記録される');
SELECT pg_temp.check(
  (SELECT before IS NULL AND after IS NULL AND 'name_enc' = ANY(changed_columns)
     FROM audit.log WHERE table_name = 'pii.customer_profiles' LIMIT 1),
  '個人情報の表は、監査ログに値を残さず列名だけ残す');
SELECT pg_temp.expect_error($$UPDATE audit.log SET actor_kind = 'x'$$, '管理者でも監査ログを書き換え');
SELECT pg_temp.expect_error($$DELETE FROM audit.log$$, '管理者でも監査ログを削除');
SET ROLE zb_app;
SELECT pg_temp.expect_error($$SELECT * FROM audit.log$$, 'アプリ本体が監査ログを直接読む');
SELECT pg_temp.expect_error(
  $$INSERT INTO audit.log (actor_kind, table_name, action) VALUES ('user', 'x', 'INSERT')$$,
  'アプリ本体が監査ログに直接書く');
RESET ROLE;

-- ---------- ログイン（0004_auth） ----------
SET ROLE zb_app;
SELECT set_config('app.actor_kind', 'user', false), set_config('app.actor_user_id', '1', false);

-- バイトはメールアドレスなしで登録できる。代表・社員はメールが必要で、小文字にそろえる
INSERT INTO core.users (display_name, kind) VALUES ('鈴木（バイト）', 'part_time');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.users (display_name, kind) VALUES ('社員A', 'staff')$$,
  'メールアドレスなしで社員を登録');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.users (email, display_name, kind) VALUES ('Staff@Example.jp', '社員B', 'staff')$$,
  '大文字まじりのメールアドレスで登録');

-- 組立端末: 登録前は鍵がなく、登録したら登録コードを消す
INSERT INTO auth.devices (name, enroll_code_hash, enroll_expires_at, registered_by)
VALUES ('組立台1', '\x01', now() + interval '10 minutes', 1);
SELECT pg_temp.expect_error(
  $$INSERT INTO auth.devices (name, token_hash, registered_by) VALUES ('鍵だけ', '\x02', 1)$$,
  '登録日なしで端末の鍵を入れる');
UPDATE auth.devices SET token_hash = '\x03', enrolled_at = now(),
                        enroll_code_hash = NULL, enroll_expires_at = NULL WHERE id = 1;

-- PIN とセッション
INSERT INTO auth.worker_pins (user_id, pin_hash, set_by) VALUES (2, 'scrypt$16384$8$1$c2FsdA$aGFzaA', 1);
SELECT pg_temp.expect_error(
  $$INSERT INTO auth.worker_pins (user_id, pin_hash, set_by) VALUES (3, '1234', 1)$$,
  'PINをハッシュにせずに保存');
INSERT INTO auth.sessions (token_hash, kind, user_id, device_id, expires_at)
VALUES ('\x10', 'worker', 2, 1, now() + interval '12 hours'),
       ('\x11', 'user', 1, NULL, now() + interval '7 days');
SELECT pg_temp.expect_error(
  $$INSERT INTO auth.sessions (token_hash, kind, user_id, expires_at) VALUES ('\x12', 'worker', 2, now() + interval '1 hour')$$,
  '端末なしで組立担当のセッションを作る');
SELECT pg_temp.expect_error($$DELETE FROM auth.sessions$$, 'アプリ本体がセッションを削除');
SELECT pg_temp.expect_error($$DELETE FROM auth.devices$$, 'アプリ本体が端末を削除');

-- ログインの記録は追記だけ
INSERT INTO auth.login_events (event, user_id, device_id) VALUES ('pin_login', 2, 1);
SELECT pg_temp.expect_error($$UPDATE auth.login_events SET event = 'logout'$$, 'ログインの記録を書き換え');
SELECT pg_temp.expect_error($$DELETE FROM auth.login_events$$, 'ログインの記録を削除');
RESET ROLE;
SELECT pg_temp.expect_error($$UPDATE auth.login_events SET detail = 'x'$$, '管理者でもログインの記録を書き換え');

SELECT pg_temp.check(
  (SELECT before IS NULL AND after IS NULL AND 'pin_hash' = ANY(changed_columns) AND actor_user_id = 1
     FROM audit.log WHERE table_name = 'auth.worker_pins' LIMIT 1),
  'PINの設定は、誰がやったかを残し、ハッシュの値は監査ログに残さない');
SELECT pg_temp.check(
  (SELECT count(*) = 0 FROM audit.log
    WHERE table_name LIKE 'auth.%' AND (before IS NOT NULL OR after IS NOT NULL)),
  'ログインの表は、監査ログに値を残さない');
SELECT pg_temp.check(
  (SELECT after ? 'kind' FROM audit.log WHERE table_name = 'core.users' ORDER BY id DESC LIMIT 1),
  '業務データの表は、これまでどおり監査ログに値を残す');

SET ROLE zb_auditor;
SELECT pg_temp.check((SELECT count(*) = 1 FROM auth.login_events), '監査用はログインの記録を読める');
SELECT pg_temp.expect_error($$SELECT token_hash FROM auth.devices$$, '監査用が端末の鍵を読む');
SELECT pg_temp.expect_error($$SELECT * FROM auth.sessions$$, '監査用がセッションを読む');
RESET ROLE;
SET ROLE zb_pii;
SELECT pg_temp.expect_error($$SELECT * FROM auth.sessions$$, '個人情報の窓口がセッションを読む');
RESET ROLE;

-- ---------- 入荷（0005_receiving） ----------
SET ROLE zb_app;
SELECT pg_temp.check((SELECT status = 'received' FROM core.purchases WHERE id = 1),
  '全部の明細を入荷した仕入れは「入荷済み」になる');

INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-RCV', '2026-10-20', 106160, 9650, 'card');
-- 送料（税抜 510円）は部品の行に振り分ける（0028）。合計を合わせるため、2行を1つの文で入れる
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
SELECT id, 1, 'Ryzen 7 9700X', 2, 52800, 4800, 510 FROM core.purchases WHERE supplier_order_no = 'SO-RCV'
UNION ALL
SELECT id, NULL, '送料', 1, 560, 50, 0 FROM core.purchases WHERE supplier_order_no = 'SO-RCV';
CREATE TEMP VIEW rcv AS
  SELECT p.id AS purchase_id, p.status, l.id AS line_id
    FROM core.purchases p JOIN core.purchase_lines l ON l.purchase_id = p.id AND l.part_model_id IS NOT NULL
   WHERE p.supplier_order_no = 'SO-RCV';
SELECT pg_temp.check((SELECT status = 'ordered' FROM rcv), '入荷前は「注文済み」');

INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
SELECT 1, line_id, 'RCV-001', 48000, 4800 FROM rcv;
SELECT pg_temp.check((SELECT status = 'partially_received' FROM rcv), '一部だけ入荷すると「一部入荷」');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
    SELECT 2, line_id, 'RCV-GPU', 89800, 8980 FROM rcv$$,
  '明細と違う型番の部品を入荷');
INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
SELECT 1, line_id, 'RCV-002', 48000, 4800 FROM rcv;
SELECT pg_temp.check((SELECT status = 'received' FROM rcv), '数がそろうと「入荷済み」（送料の明細は待たない）');
SELECT pg_temp.check(
  (SELECT array_agg(alloc_cost ORDER BY id) = '{255,255}' FROM core.part_items WHERE serial_no IN ('RCV-001', 'RCV-002')),
  '入荷した部品に送料を1個ずつ振り分ける（510円を2個で255円ずつ）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
    SELECT 1, line_id, 'RCV-003', 48000, 4800 FROM rcv$$,
  '仕入れの数より多く入荷');

DELETE FROM core.part_items WHERE serial_no = 'RCV-002';
SELECT pg_temp.check((SELECT status = 'partially_received' FROM rcv), '入荷を取り消すと「一部入荷」に戻る');

UPDATE core.purchases SET status = 'cancelled' WHERE supplier_order_no = 'SO-RCV';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
    SELECT 1, line_id, 'RCV-004', 48000, 4800 FROM rcv$$,
  '取り消した仕入れに入荷');
DELETE FROM core.part_items WHERE serial_no = 'RCV-001';
SELECT pg_temp.check((SELECT status = 'cancelled' FROM rcv), '取り消した仕入れの状態は自動で変わらない');
RESET ROLE;

-- ---------- 発送・輸送中（0006_purchase_shipments） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-SHIP', '2026-10-25', 52800, 4800, 'card');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 1, 'Ryzen 7 9700X', 1, 52800, 4800 FROM core.purchases WHERE supplier_order_no = 'SO-SHIP';
CREATE TEMP VIEW shp AS
  SELECT p.id AS purchase_id, p.status, l.id AS line_id
    FROM core.purchases p JOIN core.purchase_lines l ON l.purchase_id = p.id
   WHERE p.supplier_order_no = 'SO-SHIP';
SELECT pg_temp.check((SELECT status = 'ordered' FROM shp), '発送前は「注文済み」');

INSERT INTO core.purchase_shipments (purchase_id, carrier, tracking_no)
SELECT purchase_id, 'yamato', '123456789012' FROM shp;
SELECT pg_temp.check((SELECT status = 'in_transit' FROM shp), '発送を登録すると「輸送中」');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_shipments (purchase_id, carrier, tracking_no) SELECT purchase_id, 'yamato', '123456789012' FROM shp$$,
  '同じ運送会社の同じ追跡番号を二重に登録');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_shipments (purchase_id, carrier, tracking_no) SELECT purchase_id, 'sagawa', '1234-5678-9012' FROM shp$$,
  'ハイフンつきの追跡番号をそのまま保存');

INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
SELECT 1, line_id, 'SHIP-001', 48000, 4800 FROM shp;
SELECT pg_temp.check((SELECT status = 'received' FROM shp), '輸送中でも、全部入荷すれば「入荷済み」');
DELETE FROM core.part_items WHERE serial_no = 'SHIP-001';
SELECT pg_temp.check((SELECT status = 'in_transit' FROM shp), '入荷を取り消すと「輸送中」に戻る');
DELETE FROM core.purchase_shipments WHERE tracking_no = '123456789012';
SELECT pg_temp.check((SELECT status = 'ordered' FROM shp), '発送を消すと「注文済み」に戻る');
RESET ROLE;
SET ROLE zb_auditor;
SELECT pg_temp.check((SELECT count(*) >= 0 FROM core.purchase_shipments), '監査用は発送を読める');
RESET ROLE;

-- ---------- 書類の取り込み（0007_document_intake） ----------
SET ROLE zb_app;
INSERT INTO core.documents (kind, storage_uri, sha256, mime_type, byte_size, source, original_name)
VALUES ('receipt', 'local:aa/aaaa.pdf', repeat('a', 64), 'application/pdf', 1234, 'folder', '領収書.pdf');
SELECT pg_temp.check((SELECT review_status = 'needs_review' FROM core.documents WHERE sha256 = repeat('a', 64)),
  '取り込んだ書類は「要確認」から始まる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.documents (kind, storage_uri, sha256, mime_type, byte_size, source)
    VALUES ('receipt', 'local:aa/other.pdf', repeat('a', 64), 'application/pdf', 1234, 'upload')$$,
  '同じ中身のファイルを二重に取り込む');
SELECT pg_temp.expect_error(
  $$UPDATE core.documents SET review_status = 'done' WHERE sha256 = repeat('a', 64)$$,
  '日付・取引先・金額がないまま領収書を確認済みにする');
UPDATE core.documents SET issued_on = '2026-10-30', counterparty = 'テストショップ', amount = 52800,
                          invoice_reg_no = 'T1234567890123', review_status = 'done'
 WHERE sha256 = repeat('a', 64);
SELECT pg_temp.check((SELECT review_status = 'done' FROM core.documents WHERE sha256 = repeat('a', 64)),
  '項目がそろえば確認済みにできる');
SELECT pg_temp.expect_error(
  $$UPDATE core.documents SET storage_uri = 'local:bb/bbbb.pdf' WHERE sha256 = repeat('a', 64)$$,
  '取り込んだファイルを差し替える');
SELECT pg_temp.expect_error($$DELETE FROM core.documents$$, 'アプリ本体が書類を削除');
INSERT INTO core.document_links (document_id, entity_type, entity_id)
SELECT id, 'purchase', 1 FROM core.documents WHERE sha256 = repeat('a', 64);
DELETE FROM core.document_links WHERE entity_type = 'purchase' AND entity_id = 1;
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM core.documents$$, '管理者でも書類を削除');
SELECT pg_temp.check(
  (SELECT 'counterparty' = ANY(changed_columns) AND actor_user_id = 1 FROM audit.log
    WHERE table_name = 'core.documents' AND action = 'UPDATE' ORDER BY id DESC LIMIT 1),
  '書類の項目を直した履歴が監査ログに残る（電子帳簿保存法の訂正の履歴）');
SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM audit.log WHERE table_name = 'core.document_links'),
  '書類のひもづけの付け外しが監査ログに残る');

-- ---------- 仕入れの下書き（0008_purchase_drafts） ----------
SET ROLE zb_app;
INSERT INTO core.purchase_drafts (source, parser, supplier_id, supplier_order_no, lines)
VALUES ('paste', 'dospara', 1, 'EC0000000099', '[]');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_drafts (source, parser, supplier_order_no, lines) VALUES ('paste', 'dospara', 'EC0000000099', '[]')$$,
  '同じ注文の下書きを二重に作る');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_drafts SET status = 'confirmed' WHERE supplier_order_no = 'EC0000000099'$$,
  '仕入れなしで下書きを確定にする');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_drafts (source, parser, lines) VALUES ('paste', 'dospara', '{}')$$,
  '明細が配列でない下書き');
UPDATE core.purchase_drafts SET status = 'discarded' WHERE supplier_order_no = 'EC0000000099';
INSERT INTO core.purchase_drafts (source, parser, supplier_order_no, lines) VALUES ('paste', 'dospara', 'EC0000000099', '[]');
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.purchase_drafts WHERE supplier_order_no = 'EC0000000099'),
  '捨てた下書きと同じ注文なら、作り直せる');
SELECT pg_temp.expect_error($$DELETE FROM core.purchase_drafts$$, 'アプリ本体が下書きを削除（捨てるだけ）');

INSERT INTO core.supplier_item_aliases (supplier_id, item_key, part_model_id) VALUES (1, 'ryzen 7 9700x box', 1);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.supplier_item_aliases (supplier_id, item_key, part_model_id) VALUES (1, 'ryzen 7 9700x box', 2)$$,
  '同じショップの同じ商品名に、型番を2つ対応させる');
RESET ROLE;

-- ---------- 下書きの消費税（0009_purchase_draft_tax） ----------
SET ROLE zb_app;
INSERT INTO core.purchase_drafts (source, parser, supplier_order_no, lines, total_amount, tax_amount)
VALUES ('paste', 'joshin', '66000001', '[]', 119840, 10894);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_drafts (source, parser, supplier_order_no, lines, total_amount, tax_amount)
    VALUES ('paste', 'joshin', '66000002', '[]', 1000, 2000)$$,
  '消費税が合計より大きい下書き');
RESET ROLE;

-- ---------- 機種の構成表（0010_sku_composition） ----------
SET ROLE zb_app;
SELECT pg_temp.expect_error($$INSERT INTO core.skus (code, name) VALUES ('zb lower', 'x')$$, '形のおかしい機種コード');
INSERT INTO core.skus (code, name) VALUES ('ZB-TEST-1', 'テスト機種');
INSERT INTO core.sku_slots (sku_id, slot, category) SELECT id, 'GPU', 'gpu' FROM core.skus WHERE code = 'ZB-TEST-1';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.sku_slots (sku_id, slot, category) SELECT id, 'gpu slot', 'gpu' FROM core.skus WHERE code = 'ZB-TEST-1'$$,
  '形のおかしい枠の名前');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.sku_slot_options (slot_id, part_model_id)
    SELECT s.id, 5 FROM core.sku_slots s JOIN core.skus k ON k.id = s.sku_id WHERE k.code = 'ZB-TEST-1'$$,
  'GPU の枠にメモリを入れる');
INSERT INTO core.sku_slot_options (slot_id, part_model_id)
SELECT s.id, 2 FROM core.sku_slots s JOIN core.skus k ON k.id = s.sku_id WHERE k.code = 'ZB-TEST-1';
SELECT pg_temp.expect_error($$UPDATE core.part_models SET category = 'other' WHERE id = 2$$,
  '構成表で使っている型番の種類を変える');

INSERT INTO core.units (sku_id, status) SELECT id, 'assembling' FROM core.skus WHERE code = 'ZB-TEST-1';
SELECT pg_temp.expect_error(
  $$DELETE FROM core.sku_slots WHERE sku_id = (SELECT id FROM core.skus WHERE code = 'ZB-TEST-1')$$,
  '組立中の個体がある機種の枠を消す');
UPDATE core.sku_slots SET qty = 2 WHERE sku_id = (SELECT id FROM core.skus WHERE code = 'ZB-TEST-1');
SELECT pg_temp.check((SELECT qty = 2 FROM core.sku_slots WHERE sku_id = (SELECT id FROM core.skus WHERE code = 'ZB-TEST-1')),
  '組立中でも枠の数は変えられる');
DELETE FROM core.sku_slot_options
 WHERE slot_id = (SELECT s.id FROM core.sku_slots s JOIN core.skus k ON k.id = s.sku_id WHERE k.code = 'ZB-TEST-1');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM audit.log WHERE table_name = 'core.sku_slot_options'
     AND row_id = (SELECT s.id::text FROM core.sku_slots s JOIN core.skus k ON k.id = s.sku_id WHERE k.code = 'ZB-TEST-1')),
  '使ってよい型番の追加・削除が監査ログに残る');

-- ---------- 付けなくてもよい枠・自由枠・個体のメモ（0011） ----------
SET ROLE zb_app;
INSERT INTO core.sku_slots (sku_id, slot, category, qty, required, any_part) VALUES (1, 'EXTRA', 'other', 5, false, true);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.sku_slots (sku_id, slot, category, any_part) VALUES (1, 'EXTRA2', 'gpu', true)$$,
  '自由枠の種類を other 以外にする');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.sku_slot_options (slot_id, part_model_id)
    SELECT id, 2 FROM core.sku_slots WHERE sku_id = 1 AND slot = 'EXTRA'$$,
  '自由枠に使ってよい型番を決める');
INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax) VALUES (4, 'FREE-001', 1000);
INSERT INTO core.unit_parts (unit_id, part_item_id, slot, installed_by)
SELECT 2, id, 'EXTRA', 2 FROM core.part_items WHERE serial_no = 'FREE-001';
SELECT pg_temp.check(
  (SELECT status = 'installed' FROM core.part_items WHERE serial_no = 'FREE-001'),
  '自由枠には、構成表にない型番でも理由なしで付けられる');
SELECT pg_temp.check(
  (SELECT bool_and(required) FROM core.sku_slots WHERE slot <> 'EXTRA'),
  'これまでの枠は「必ず付ける」のまま');

INSERT INTO core.unit_notes (unit_id, note, created_by) VALUES (2, 'LEDテープを追加', 2);
SELECT pg_temp.expect_error($$INSERT INTO core.unit_notes (unit_id, note) VALUES (2, '   ')$$, '空のメモ');
SELECT pg_temp.expect_error($$DELETE FROM core.unit_notes$$, 'アプリ本体がメモを削除（取り消しにする）');
UPDATE core.unit_notes SET removed_at = now(), removed_by = 1 WHERE note = 'LEDテープを追加';
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM audit.log WHERE table_name = 'core.unit_notes'),
  'メモの追加と取り消しが監査ログに残る');

-- ---------- 管理番号シール（0012_label_printed） ----------
SET ROLE zb_app;
SELECT pg_temp.check(
  (SELECT count(*) > 0 FROM core.units WHERE label_printed_at IS NULL),
  '発行したばかりの個体は、シールを刷っていない');
UPDATE core.units SET label_printed_at = now() WHERE id = 1;
RESET ROLE;
SELECT pg_temp.check(
  (SELECT 'label_printed_at' = ANY(changed_columns) FROM audit.log
    WHERE table_name = 'core.units' AND action = 'UPDATE' ORDER BY id DESC LIMIT 1),
  'シールを刷った記録が監査ログに残る');

-- ---------- 検品の3段階と写真（0013_inspection_stages） ----------
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.roles WHERE code = 'inspector'), '検品担当の役割がある');
SELECT pg_temp.check(
  (SELECT (l.value ? 'maxCpuTempC') AND jsonb_array_length(c.value->'final') > 0
     FROM core.settings l, core.settings c
    WHERE l.key = 'inspection.limits' AND c.key = 'inspection.checklist'),
  '検品の上限とチェックリストの初期値が入っている');
SET ROLE zb_app;
INSERT INTO core.units (mgmt_no, sku_id, status, assembled_by) VALUES ('ZB-2611-0901', 1, 'assembling', 2);
CREATE TEMP VIEW insp_unit AS SELECT id FROM core.units WHERE mgmt_no = 'ZB-2611-0901';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'assembled', 'fail' FROM insp_unit$$,
  '組立中（検品中でない）の個体を検品');
UPDATE core.units SET status = 'inspecting', assembled_at = now() WHERE mgmt_no = 'ZB-2611-0901';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, note, next_action)
    SELECT id, 2, 'assembled', 'fail', 'x', 'retry' FROM insp_unit$$,
  '組み立てた本人が検品');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'assembled', 'pass' FROM insp_unit$$,
  '配線の写真なしで①に合格');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c)
    SELECT id, 1, 'software', 'pass', 60, 70 FROM insp_unit$$,
  '①の前に②を記録');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by)
    SELECT id, 'assembled', 'boot', 'local:aa/x.jpg', repeat('a', 64), 'image/jpeg', 100, 1 FROM insp_unit$$,
  '①に起動の写真（段階と種類が合わない）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by)
    SELECT id, 'assembled', 'wiring', 'local:aa/x.pdf', repeat('a', 64), 'application/pdf', 100, 1 FROM insp_unit$$,
  '写真でないファイル');
INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by)
SELECT id, 'assembled', 'wiring', 'local:aa/' || repeat('a', 64) || '.jpg', repeat('a', 64), 'image/jpeg', 100, 1 FROM insp_unit;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'assembled', 'fail' FROM insp_unit$$,
  '不合格なのに理由と次の手（やり直す／組立に戻す）がない');
INSERT INTO core.inspections (unit_id, inspector_id, stage, result, checklist)
SELECT id, 1, 'assembled', 'pass', '{"配線":true}' FROM insp_unit;
UPDATE core.inspection_photos SET inspection_id = (SELECT max(id) FROM core.inspections)
 WHERE unit_id = (SELECT id FROM insp_unit) AND inspection_id IS NULL;
SELECT pg_temp.check(
  (SELECT finished_at IS NOT NULL FROM core.inspections WHERE id = (SELECT max(id) FROM core.inspections)),
  '①に合格した（終わった時刻はデータベースが入れる）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'assembled', 'pass' FROM insp_unit$$,
  '合格した段階をもう一度記録');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'software', 'pass' FROM insp_unit$$,
  '負荷試験の時間と CPU 温度なしで②に合格');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c, warnings)
    SELECT id, 1, 'software', 'pass', 60, 95, ARRAY['CPU 95℃（上限 90℃）'] FROM insp_unit$$,
  '上限を超えたのに理由なしで合格');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c)
    SELECT id, 1, 'software', 'pass', 60, 300 FROM insp_unit$$,
  'ありえない温度');
INSERT INTO core.inspections (unit_id, inspector_id, stage, result, note, next_action)
SELECT id, 1, 'software', 'fail', 'Windows の認証が通らない', 'retry' FROM insp_unit;
INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c, warnings, warning_reason,
                              benchmarks)
SELECT id, 1, 'software', 'pass', 60, 92, ARRAY['CPU 92℃（上限 90℃）'], '室温 32℃。メーカーの許容内', '[{"name":"Cinebench","score":19000}]'
  FROM insp_unit;
SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM core.inspections WHERE unit_id = (SELECT id FROM insp_unit) AND stage = 'software'),
  '②は不合格のあとやり直して、理由を書いて合格');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'final', 'pass' FROM insp_unit$$,
  '起動の写真なしで③に合格');
INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by)
SELECT id, 'final', 'boot', 'local:bb/' || repeat('b', 64) || '.jpg', repeat('b', 64), 'image/jpeg', 100, 1 FROM insp_unit;
INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'final', 'pass' FROM insp_unit;
SELECT pg_temp.check(
  (SELECT count(*) = 4 FROM core.inspections WHERE unit_id = (SELECT id FROM insp_unit)),
  '③まで記録できた');

-- 記録と写真は直せない・消せない
SELECT pg_temp.expect_error($$UPDATE core.inspections SET result = 'fail'$$, 'アプリ本体が検品の記録を直す');
SELECT pg_temp.expect_error($$DELETE FROM core.inspections$$, 'アプリ本体が検品の記録を消す');
SELECT pg_temp.expect_error($$DELETE FROM core.inspection_photos$$, '写真を消す');
SELECT pg_temp.expect_error($$UPDATE core.inspection_photos SET sha256 = repeat('c', 64)$$, '写真の中身を差し替える');
SELECT pg_temp.expect_error(
  $$UPDATE core.inspection_photos SET removed_at = now(), removed_by = 1 WHERE kind = 'wiring'$$,
  '記録に使った写真を取り消す');
RESET ROLE;
SELECT pg_temp.expect_error($$UPDATE core.inspections SET note = 'x'$$, '管理者でも検品の記録は直せない');
SET ROLE zb_app;

-- 組立に戻したら①からやり直し（前の回の合格・写真は使えない）
UPDATE core.units SET status = 'assembling' WHERE mgmt_no = 'ZB-2611-0901';
UPDATE core.units SET status = 'inspecting', assembled_at = now() WHERE mgmt_no = 'ZB-2611-0901';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c)
    SELECT id, 1, 'software', 'pass', 60, 70 FROM insp_unit$$,
  '組立に戻したあと、①をとばして②');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'assembled', 'pass' FROM insp_unit$$,
  '組立に戻したあと、前の回の写真で①に合格');
INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by)
SELECT id, 'assembled', 'wiring', 'local:cc/' || repeat('c', 64) || '.jpg', repeat('c', 64), 'image/jpeg', 100, 1 FROM insp_unit;
UPDATE core.inspection_photos SET removed_at = now(), removed_by = 1 WHERE sha256 = repeat('c', 64);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, 1, 'assembled', 'pass' FROM insp_unit$$,
  '取り消した写真で①に合格');
SELECT pg_temp.expect_error(
  $$UPDATE core.inspection_photos SET removed_at = NULL, removed_by = NULL WHERE sha256 = repeat('c', 64)$$,
  '取り消した写真を戻す');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) >= 4 FROM audit.log WHERE table_name = 'core.inspection_photos'),
  '写真の追加・ひもづけ・取り消しが監査ログに残る');
SELECT pg_temp.check(
  (SELECT count(*) = 4 FROM audit.log WHERE table_name = 'core.inspections'
     AND row_id IN (SELECT id::text FROM core.inspections WHERE unit_id = (SELECT id FROM insp_unit))),
  '検品の記録が監査ログに残る');

-- ---------- Amazon の出荷方法と出品（0014_amazon_fulfillment） ----------
SET ROLE zb_app;
UPDATE core.skus SET amazon_fulfillment = 'both' WHERE id = 1;
SELECT pg_temp.expect_error($$UPDATE core.skus SET amazon_fulfillment = 'amazon' WHERE id = 1$$, '出荷方法にない値');
INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES
  (1, 'fba', 'ZB-G5070-R7-FBA', 'B0TEST0001'),
  (1, 'fbm', 'ZB-G5070-R7-FBM', 'B0TEST0001');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES (1, 'fba', 'ZB-OTHER', 'B0TEST0001')$$,
  '同じ機種に、使っている FBA の出品を2つ');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES (2, 'fba', 'ZB-G5070-R7-FBA', 'B0TEST0002')$$,
  '同じセラー SKU を別の機種に');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES (2, 'fba', 'ZB G5060', 'B0TEST0002')$$,
  'セラー SKU に空白');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES (2, 'fba', 'ZB-G5060-FBA', 'b0test')$$,
  'ASIN の形がちがう');
SELECT pg_temp.expect_error($$UPDATE core.amazon_listings SET sku_id = 2 WHERE seller_sku = 'ZB-G5070-R7-FBA'$$, '出品を別の機種に付け替える');
SELECT pg_temp.expect_error($$UPDATE core.amazon_listings SET fulfillment = 'fbm' WHERE seller_sku = 'ZB-G5070-R7-FBA'$$, '出品の出荷方法を変える');
SELECT pg_temp.expect_error($$DELETE FROM core.amazon_listings$$, 'アプリ本体が出品を消す');
UPDATE core.amazon_listings SET active = false WHERE seller_sku = 'ZB-G5070-R7-FBA';
INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES (1, 'fba', 'ZB-G5070-R7-FBA2', 'B0TEST0001');
SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM core.amazon_listings WHERE sku_id = 1 AND fulfillment = 'fba'),
  '止めた出品は残り、新しい出品を登録できる');
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM core.amazon_listings$$, '管理者でも出品は消せない');
SELECT pg_temp.check(
  (SELECT count(*) = 4 FROM audit.log WHERE table_name = 'core.amazon_listings'),
  '出品の登録と停止が監査ログに残る');

-- ---------- FBA 納品（0015_fba_inbound） ----------
SET ROLE zb_app;
INSERT INTO core.units (mgmt_no, sku_id, status, assembled_by, inspected_by) VALUES
  ('ZB-2611-0801', 1, 'ready', 2, 1), ('ZB-2611-0802', 1, 'ready', 2, 1),
  ('ZB-2611-0803', 1, 'inspecting', 2, NULL), ('ZB-2611-0804', 2, 'ready', 2, 1);
INSERT INTO core.fba_shipments (created_by) VALUES (1);
CREATE TEMP VIEW fba1 AS SELECT min(id) AS id FROM core.fba_shipments;
INSERT INTO core.fba_shipment_units (shipment_id, unit_id, added_by)
SELECT (SELECT id FROM fba1), id, 1 FROM core.units WHERE mgmt_no IN ('ZB-2611-0801', 'ZB-2611-0802');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.fba_shipment_units (shipment_id, unit_id) SELECT (SELECT id FROM fba1), id FROM core.units WHERE mgmt_no = 'ZB-2611-0803'$$,
  '検品が終わっていない個体を納品に入れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.fba_shipment_units (shipment_id, unit_id) SELECT (SELECT id FROM fba1), id FROM core.units WHERE mgmt_no = 'ZB-2611-0804'$$,
  'FBA で売る設定でない機種の個体を納品に入れる');
INSERT INTO core.fba_shipments (created_by) VALUES (1);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.fba_shipment_units (shipment_id, unit_id) SELECT (SELECT max(id) FROM core.fba_shipments), id FROM core.units WHERE mgmt_no = 'ZB-2611-0801'$$,
  '別の納品に入っている個体を、もう1つの納品に入れる');
UPDATE core.fba_shipments SET status = 'cancelled' WHERE id = (SELECT max(id) FROM core.fba_shipments);
SELECT pg_temp.expect_error($$UPDATE core.fba_shipments SET status = 'draft' WHERE status = 'cancelled'$$, '取り消した納品を戻す');
SELECT pg_temp.expect_error($$UPDATE core.fba_shipments SET amazon_shipment_id = 'ABC123' WHERE id = (SELECT id FROM fba1)$$, 'Amazon の番号の形がちがう');
SELECT pg_temp.expect_error(
  $$UPDATE core.fba_shipments SET status = 'shipped', shipped_at = now() WHERE id = (SELECT id FROM fba1)$$,
  'Amazon の番号なしで発送');
SELECT pg_temp.expect_error(
  $$UPDATE core.fba_shipments SET status = 'closed', closed_at = now() WHERE id = (SELECT id FROM fba1)$$,
  '下書きからいきなり完了');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.fba_shipment_receipts (shipment_id, sku_id, received_qty) SELECT id, 1, 1 FROM fba1$$,
  '発送前に受領数を入れる');
UPDATE core.fba_shipment_units SET tracking_no = '4567-8901-2345' WHERE unit_id = (SELECT id FROM core.units WHERE mgmt_no = 'ZB-2611-0801');
UPDATE core.fba_shipments SET amazon_shipment_id = 'FBA15TEST001', destination_fc = 'NRT5', carrier = 'yamato',
                              status = 'shipped', shipped_at = now()
 WHERE id = (SELECT id FROM fba1);
SELECT pg_temp.check(
  (SELECT bool_and(status = 'inbound_to_fba' AND ship_destination = 'fba' AND shipped_at IS NOT NULL)
     FROM core.units WHERE mgmt_no IN ('ZB-2611-0801', 'ZB-2611-0802')),
  '発送すると、入れた個体は「FBA へ輸送中」になる');
SELECT pg_temp.expect_error(
  $$DELETE FROM core.fba_shipment_units WHERE shipment_id = (SELECT id FROM fba1)$$, '発送した納品から個体を外す');
SELECT pg_temp.expect_error(
  $$UPDATE core.fba_shipments SET amazon_shipment_id = 'FBA15TEST999' WHERE id = (SELECT id FROM fba1)$$, '発送後に Amazon の番号を変える');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.fba_shipment_receipts (shipment_id, sku_id, received_qty) SELECT id, 1, 3 FROM fba1$$,
  '送った台数より多い受領数');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.fba_shipment_receipts (shipment_id, sku_id, received_qty) SELECT id, 2, 1 FROM fba1$$,
  '納品に入っていない機種の受領数');
INSERT INTO core.fba_shipment_receipts (shipment_id, sku_id, received_qty) SELECT id, 1, 1 FROM fba1;
UPDATE core.fba_shipments SET status = 'receiving' WHERE id = (SELECT id FROM fba1);
SELECT pg_temp.expect_error(
  $$UPDATE core.fba_shipments SET status = 'closed', closed_at = now() WHERE id = (SELECT id FROM fba1)$$,
  '全部受領される前に完了');
UPDATE core.fba_shipment_receipts SET received_qty = 2 WHERE shipment_id = (SELECT id FROM fba1);
UPDATE core.fba_shipments SET status = 'closed', closed_at = now() WHERE id = (SELECT id FROM fba1);
SELECT pg_temp.check(
  (SELECT bool_and(status = 'at_fba') FROM core.units WHERE mgmt_no IN ('ZB-2611-0801', 'ZB-2611-0802')),
  '全部受領されて完了すると、個体は「FBA 在庫」になる');
SELECT pg_temp.expect_error(
  $$UPDATE core.fba_shipment_receipts SET received_qty = 1 WHERE shipment_id = (SELECT id FROM fba1)$$, '完了した納品の受領数を直す');
SELECT pg_temp.expect_error($$DELETE FROM core.fba_shipments$$, 'アプリ本体が納品を消す');
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM core.fba_shipments WHERE status = 'closed'$$, '管理者でも納品は消せない');
SELECT pg_temp.check(
  (SELECT count(*) >= 3 FROM audit.log WHERE table_name = 'core.fba_shipment_units')
  AND (SELECT count(*) >= 2 FROM audit.log WHERE table_name = 'core.fba_shipment_receipts'),
  '納品への出し入れと受領数が監査ログに残る');

-- ---------- 自社出荷（0016_fbm_shipping） ----------
SET ROLE zb_app;
INSERT INTO core.units (mgmt_no, sku_id, status, assembled_by, inspected_by) VALUES
  ('ZB-2611-0811', 1, 'ready', 2, 1), ('ZB-2611-0812', 1, 'ready', 2, 1), ('ZB-2611-0813', 2, 'ready', 2, 1);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.orders (channel, external_order_no, ordered_at, total_amount) VALUES ('amazon', '250-123', now(), 1)$$,
  'Amazon の注文番号の形がちがう');
INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount, ship_by, created_by)
VALUES ('amazon', '250-0000000-0000811', false, now(), 699600, current_date + 2, 1);
CREATE TEMP VIEW fbm1 AS SELECT id FROM core.orders WHERE external_order_no = '250-0000000-0000811';
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price) SELECT id, 1, 'ZB-G5070-R7', 2, 349800 FROM fbm1;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.order_units (order_id, unit_id, link_method) SELECT (SELECT id FROM fbm1), id, 'shipping' FROM core.units WHERE mgmt_no = 'ZB-2611-0803'$$,
  '出荷待ちでない個体を注文に結びつける');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.order_units (order_id, unit_id, link_method) SELECT (SELECT id FROM fbm1), id, 'shipping' FROM core.units WHERE mgmt_no = 'ZB-2611-0813'$$,
  '注文とちがう機種の個体を結びつける');
INSERT INTO core.order_units (order_id, unit_id, link_method, linked_by)
SELECT (SELECT id FROM fbm1), id, 'shipping', 1 FROM core.units WHERE mgmt_no = 'ZB-2611-0811';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.order_units (order_id, unit_id, link_method) SELECT (SELECT id FROM fbm1), id, 'shipping' FROM core.units WHERE mgmt_no = 'ZB-2611-0811'$$,
  '同じ個体を二重に結びつける');
SELECT pg_temp.expect_error(
  $$UPDATE core.orders SET status = 'shipped', carrier = 'yamato' WHERE id = (SELECT id FROM fbm1)$$,
  '注文の数だけ個体が結びつく前に発送');
INSERT INTO core.order_units (order_id, unit_id, link_method, linked_by)
SELECT (SELECT id FROM fbm1), id, 'shipping', 1 FROM core.units WHERE mgmt_no = 'ZB-2611-0812';
UPDATE core.order_units SET tracking_no = '1111-2222-3333' WHERE order_id = (SELECT id FROM fbm1);
SELECT pg_temp.expect_error(
  $$UPDATE core.orders SET status = 'shipped' WHERE id = (SELECT id FROM fbm1)$$, '運送会社なしで発送');
SELECT pg_temp.expect_error(
  $$UPDATE core.orders SET ship_notified_at = now() WHERE id = (SELECT id FROM fbm1)$$, '発送前に出荷通知を記録');
UPDATE core.orders SET status = 'shipped', carrier = 'yamato' WHERE id = (SELECT id FROM fbm1);
SELECT pg_temp.check(
  (SELECT bool_and(status = 'shipped' AND ship_destination = 'customer' AND shipped_at IS NOT NULL)
     FROM core.units WHERE mgmt_no IN ('ZB-2611-0811', 'ZB-2611-0812'))
  AND (SELECT shipped_at IS NOT NULL FROM core.orders WHERE id = (SELECT id FROM fbm1)),
  '発送すると、結びついた個体は「出荷済み」（お客様へ）になる');
SELECT pg_temp.expect_error(
  $$UPDATE core.order_units SET unlinked_at = now(), unlink_reason = 'x' WHERE order_id = (SELECT id FROM fbm1)$$,
  '発送した注文から個体を外す');
SELECT pg_temp.expect_error($$UPDATE core.orders SET status = 'open' WHERE id = (SELECT id FROM fbm1)$$, '発送した注文を受付中に戻す');
UPDATE core.orders SET ship_notified_at = now(), ship_notified_by = 1 WHERE id = (SELECT id FROM fbm1);
SELECT pg_temp.expect_error($$DELETE FROM core.order_units$$, 'アプリ本体が注文と個体の結びつきを消す');
SELECT pg_temp.expect_error($$DELETE FROM core.orders WHERE id = (SELECT id FROM fbm1)$$, '注文を消す');

-- 取り消し：結びついた個体を外してから。個体は出荷待ちのまま
INSERT INTO core.orders (channel, external_order_no, is_fba, ordered_at, total_amount)
VALUES ('amazon', '250-0000000-0000812', false, now(), 239800);
INSERT INTO core.order_lines (order_id, sku_id, description, qty, unit_price)
SELECT id, 2, 'ZB-G5060-R5', 1, 239800 FROM core.orders WHERE external_order_no = '250-0000000-0000812';
INSERT INTO core.order_units (order_id, unit_id, link_method)
SELECT o.id, u.id, 'shipping' FROM core.orders o, core.units u WHERE o.external_order_no = '250-0000000-0000812' AND u.mgmt_no = 'ZB-2611-0813';
SELECT pg_temp.expect_error(
  $$UPDATE core.orders SET status = 'cancelled', cancel_reason = 'お客様都合' WHERE external_order_no = '250-0000000-0000812'$$,
  '個体が結びついたまま取り消す');
UPDATE core.order_units SET unlinked_at = now(), unlink_reason = '注文の取り消し'
 WHERE order_id = (SELECT id FROM core.orders WHERE external_order_no = '250-0000000-0000812');
SELECT pg_temp.expect_error(
  $$UPDATE core.orders SET status = 'cancelled' WHERE external_order_no = '250-0000000-0000812'$$, '理由なしで取り消す');
UPDATE core.orders SET status = 'cancelled', cancel_reason = 'お客様都合' WHERE external_order_no = '250-0000000-0000812';
SELECT pg_temp.check(
  (SELECT status = 'ready' FROM core.units WHERE mgmt_no = 'ZB-2611-0813'),
  '取り消した注文の個体は、出荷待ちのまま');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) >= 4 FROM audit.log WHERE table_name = 'core.order_units'),
  '注文と個体の結びつけ・送り状番号・外したことが監査ログに残る');

-- ---------- ToDo の決まり（0017_task_rules） ----------
SET ROLE zb_app;
INSERT INTO core.tasks (title, role_code, source_kind, source_ref, due_at)
VALUES ('自社出荷：250-0000000-0000811 を出荷する', 'factory_manager', 'system', 'order:999', now() + interval '1 day');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.tasks (title, role_code, source_kind, source_ref) VALUES ('二重', 'factory_manager', 'system', 'order:999')$$,
  '同じ発生元の、終わっていないタスクを2つ作る');
SELECT pg_temp.expect_error($$INSERT INTO core.tasks (title, role_code, source_kind) VALUES ('  ', 'ceo', 'manual')$$, '空の題名');
SELECT pg_temp.expect_error(
  $$UPDATE core.tasks SET source_ref = 'order:1' WHERE source_ref = 'order:999'$$, 'タスクの発生元を変える');
SELECT pg_temp.expect_error(
  $$UPDATE core.tasks SET status = 'cancelled' WHERE source_ref = 'order:999'$$, '理由なしでタスクを取り消す');
UPDATE core.tasks SET status = 'cancelled', cancel_reason = '注文の取り消し' WHERE source_ref = 'order:999';
INSERT INTO core.tasks (title, role_code, source_kind, source_ref) VALUES ('作り直し', 'factory_manager', 'system', 'order:999');
SELECT pg_temp.check(
  (SELECT count(*) = 2 FROM core.tasks WHERE source_ref = 'order:999'),
  '取り消したあとなら、同じ発生元のタスクをまた作れる');
SELECT pg_temp.expect_error(
  $$UPDATE core.tasks SET status = 'todo', cancel_reason = NULL WHERE source_ref = 'order:999' AND status = 'cancelled'$$,
  '終わったタスクを戻す');
SELECT pg_temp.expect_error($$DELETE FROM core.tasks$$, 'アプリ本体がタスクを消す');
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM core.tasks WHERE source_ref = 'order:999'$$, '管理者でもタスクは消せない');

-- ---------- 注文の取り込みの記録（0018_amazon_order_sync） ----------
SET ROLE zb_app;
INSERT INTO core.integration_runs (kind, mode, cursor_from) VALUES ('amazon_orders', 'incremental', now() - interval '5 minutes');
SELECT pg_temp.expect_error(
  $$UPDATE core.integration_runs SET finished_at = now(), ok = false WHERE kind = 'amazon_orders'$$, '失敗なのに理由がない');
UPDATE core.integration_runs SET finished_at = now(), ok = true, cursor_to = now(), summary = '{"created": 1}' WHERE kind = 'amazon_orders';
SELECT pg_temp.expect_error($$UPDATE core.integration_runs SET summary = '{}'$$, '終わった取り込みの記録を書き換える');
SELECT pg_temp.expect_error($$DELETE FROM core.integration_runs$$, '取り込みの記録を消す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.integration_runs (kind, mode) VALUES ('rakuten', 'incremental')$$, '決まっていない取り込みの種類');
SELECT pg_temp.check(
  (SELECT source = 'manual' AND amazon_status IS NULL FROM core.orders WHERE external_order_no = '250-0000000-0000811'),
  'これまでの注文は「手で登録」のまま');
RESET ROLE;

-- ---------- バックアップのロールと記録（0019_db_backup） ----------
-- 新しい表を足すたびに、バックアップから漏れていないかをここで見つける
CREATE TABLE core.zz_backup_probe (id int);   -- マイグレーションのあとに足した表も読めるか（既定の権限）
SELECT pg_temp.check(
  (SELECT count(*) = 0 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('core', 'pii', 'audit', 'auth', 'public') AND c.relkind IN ('r', 'p', 'S')
      AND NOT has_table_privilege('zb_backup', c.oid, 'SELECT')),
  'バックアップのロールは、全部の区画の全部の表と番号（個人情報を含む）を読める');
DROP TABLE core.zz_backup_probe;
SELECT pg_temp.check(
  (SELECT count(*) = 0 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('core', 'pii', 'audit', 'auth', 'public') AND c.relkind IN ('r', 'p')
      AND (c.oid <> 'core.integration_runs'::regclass
           AND (has_table_privilege('zb_backup', c.oid, 'INSERT') OR has_table_privilege('zb_backup', c.oid, 'UPDATE')))
       OR has_table_privilege('zb_backup', c.oid, 'DELETE') OR has_table_privilege('zb_backup', c.oid, 'TRUNCATE')),
  'バックアップのロールが書けるのは、取り込みの記録の表だけ（消すことはどこもできない）');
SELECT pg_temp.check(
  (SELECT NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication) FROM pg_roles WHERE rolname = 'zb_backup'),
  'バックアップのロールに強い権限はない');

SET ROLE zb_backup;
SELECT pg_temp.check((SELECT count(*) >= 0 FROM pii.customer_profiles), 'バックアップのロールは個人情報の表も読める');
INSERT INTO core.integration_runs (kind, mode) VALUES ('db_backup', 'scheduled');
UPDATE core.integration_runs SET finished_at = now(), ok = true, summary = '{"bytes": 1234}' WHERE kind = 'db_backup';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_orders', 'incremental')$$,
  'バックアップのロールが注文の取り込みの記録を作る');
SELECT pg_temp.expect_error($$UPDATE core.integration_runs SET summary = '{}' WHERE kind = 'amazon_orders'$$,
  'バックアップのロールが注文の取り込みの記録を変える');
SELECT pg_temp.expect_error($$INSERT INTO core.skus (code, name, list_price) VALUES ('ZB-X', 'x', 1)$$,
  'バックアップのロールが業務データを書く');
SELECT pg_temp.expect_error($$DELETE FROM core.integration_runs WHERE kind = 'db_backup'$$, 'バックアップの記録を消す');
RESET ROLE;
INSERT INTO core.integration_runs (kind, mode) VALUES ('db_backup', 'manual');
SELECT pg_temp.expect_error(
  $$UPDATE core.integration_runs SET kind = 'amazon_orders' WHERE kind = 'db_backup' AND finished_at IS NULL$$,
  '記録の種類を変える');
UPDATE core.integration_runs SET finished_at = now(), ok = false, error = 'テスト' WHERE kind = 'db_backup' AND finished_at IS NULL;
SET ROLE zb_app;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM core.integration_runs WHERE kind = 'db_backup' AND ok),
  'アプリはバックアップの記録を読める（ホームの警告用）');
RESET ROLE;

-- ---------- 復元の試験の記録（0020_restore_test） ----------
INSERT INTO core.integration_runs (kind, mode, finished_at, ok, summary)
  VALUES ('restore_test', 'manual', now(), true, '{"tables": 57, "mismatches": []}');
SET ROLE zb_backup;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.integration_runs (kind, mode) VALUES ('restore_test', 'manual')$$,
  'バックアップのロールが復元の試験の記録を作る');
RESET ROLE;
SET ROLE zb_app;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM core.integration_runs WHERE kind = 'restore_test' AND ok),
  'アプリは復元の試験の記録を読める（ホームの知らせ用）');
RESET ROLE;

-- ---------- 外に出る操作の記録（0021_outbound_actions） ----------
SET ROLE zb_app;
INSERT INTO core.outbound_actions (kind, subject_type, subject_id, payload, approved_by)
  VALUES ('amazon_ship_confirm', 'order', 1, '{"orderNo": "250-0000000-0000811"}', 1);
SELECT pg_temp.expect_error(
  $$UPDATE core.outbound_actions SET payload = '{"orderNo": "x"}' WHERE kind = 'amazon_ship_confirm'$$,
  '承認した中身をあとから変える');
SELECT pg_temp.expect_error(
  $$UPDATE core.outbound_actions SET status = 'failed', finished_at = now() WHERE kind = 'amazon_ship_confirm'$$,
  '失敗なのに理由がない');
UPDATE core.outbound_actions SET status = 'sent', finished_at = now() WHERE kind = 'amazon_ship_confirm';
SELECT pg_temp.expect_error(
  $$UPDATE core.outbound_actions SET status = 'failed', finished_at = now(), error = 'x' WHERE kind = 'amazon_ship_confirm'$$,
  '終わった送信の記録を変える');
SELECT pg_temp.expect_error($$DELETE FROM core.outbound_actions$$, '外に出る操作の記録を消す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.outbound_actions (kind, subject_type, subject_id, payload, approved_by) VALUES ('line_message', 'order', 1, '{}', 1)$$,
  '決まっていない種類の送信');
SELECT pg_temp.expect_error(
  $$UPDATE core.orders SET ship_notified_via = 'sp_api' WHERE ship_notified_at IS NULL AND id = (SELECT min(id) FROM core.orders WHERE ship_notified_at IS NULL)$$,
  '出荷通知をしていないのに、通知の方法だけ入れる');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) >= 1 FROM audit.log WHERE table_name = 'core.outbound_actions'),
  '外に出る操作の記録は監査ログにも残る');
SELECT pg_temp.expect_error($$DELETE FROM core.outbound_actions$$, '管理者でも外に出る操作の記録は消せない');

-- ---------- FBA の在庫と販売ペースの取り込み（0022_fba_inventory_sync） ----------
SET ROLE zb_app;
INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_fba', 'incremental');
SELECT pg_temp.check(
  (SELECT (value #>> '{}')::int = 10 FROM core.settings WHERE key = 'fba_lead_time_days')
   AND (SELECT (value #>> '{}')::int = 30 FROM core.settings WHERE key = 'fba_cover_days'),
  '組立から受領までは10日、補充は30日分を目安にする');
RESET ROLE;

-- ---------- 自社出荷の作り方と出品数の反映（0023_fbm_stock_policy） ----------
SET ROLE zb_app;
SELECT pg_temp.check(
  (SELECT fbm_policy = 'stock' AND fbm_stock_target = 1 AND fbm_max_to_order = 2 FROM core.skus WHERE code = 'ZB-G5070-R7'),
  '自社出荷の作り方は、はじめは作り置き1台（注文を受けてから組むなら2台まで）');
UPDATE core.skus SET fbm_policy = 'to_order', fbm_max_to_order = 3 WHERE code = 'ZB-G5070-R7';
SELECT pg_temp.expect_error($$UPDATE core.skus SET fbm_policy = 'dropship' WHERE code = 'ZB-G5070-R7'$$, '決まっていない作り方');
SELECT pg_temp.expect_error($$UPDATE core.skus SET fbm_stock_target = -1 WHERE code = 'ZB-G5070-R7'$$, '作り置きの台数がマイナス');
INSERT INTO core.outbound_actions (kind, subject_type, subject_id, payload, approved_by)
  VALUES ('amazon_listing_qty', 'sku', 1, '{"sellerSku": "ZB-G5070-R7-FBM", "quantity": 2}', 1);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.outbound_actions (kind, subject_type, subject_id, payload, approved_by) VALUES ('amazon_listing_qty', 'customer', 1, '{}', 1)$$,
  '決まっていない相手への送信');
UPDATE core.skus SET fbm_policy = 'stock', fbm_max_to_order = 2 WHERE code = 'ZB-G5070-R7';
RESET ROLE;

-- ---------- Amazon の入金と取引の取り込み（0024_amazon_finance） ----------
SET ROLE zb_app;
INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_finance', 'incremental');
INSERT INTO core.amazon_settlements (settlement_id, period_start, total_amount)
  VALUES ('TEST-GROUP-OPEN', '2026-11-01T00:00:00Z', 5000);
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_settlements SET processing_status = 'Closed' WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締まったのに期間の終わりがない');
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_settlements SET transactions_complete = true WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締め前なのに取り込み終えたことにする');
-- 内訳の合計が合う取引は入る（取引と内訳を1つのトランザクションで入れる）
BEGIN;
INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, posted_at, order_no, seller_sku, quantity, total_amount)
  SELECT id, 'TX-1', 'Shipment', '2026-11-02T00:00:00Z', '503-0000000-0000901', 'ZB-G5070-R7-FBA', 1, 5000
    FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN';
INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount)
  SELECT id, n, label, cat, amt FROM core.amazon_transactions,
    (VALUES (1, 'Sales / ProductCharges / Principal', 'sales', 6000), (2, 'Expenses / AmazonFees / Commission', 'amazon_fees', -1000))
      AS v(n, label, cat, amt)
   WHERE transaction_key = 'TX-1';
COMMIT;
RESET ROLE;
SELECT pg_temp.check(
  (SELECT sum(l.amount) = 5000 FROM core.amazon_transaction_lines l JOIN core.amazon_transactions t ON t.id = l.transaction_id
    WHERE t.transaction_key = 'TX-1'),
  '取引の内訳を入れられる');
SET ROLE zb_app;
-- 内訳の合計が合わない取引は、コミットのときに止まる
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, posted_at, total_amount)
      SELECT id, 'TX-BAD', 'Shipment', now(), 100 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN';
    INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount)
      SELECT id, 1, 'Sales', 'sales', 90 FROM core.amazon_transactions WHERE transaction_key = 'TX-BAD';
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '取引の内訳の合計が金額と合わない');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    UPDATE core.amazon_transaction_lines SET amount = 1 WHERE line_no = 2
       AND transaction_id = (SELECT id FROM core.amazon_transactions WHERE transaction_key = 'TX-1');
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, 'あとから内訳だけを変えて合計を崩す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_transaction_lines (transaction_id, line_no, label, category, amount)
      SELECT id, 9, 'x', 'gift', 0 FROM core.amazon_transactions WHERE transaction_key = 'TX-1'$$,
  '決まっていない区分');
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_transactions SET order_no = 'NOT-AN-ORDER' WHERE transaction_key = 'TX-1'$$,
  '注文番号の形がちがう');
-- 締めて、取り込み終えたら変えられない
UPDATE core.amazon_settlements
   SET processing_status = 'Closed', period_end = '2026-11-14T00:00:00Z', deposit_date = '2026-11-16', transactions_complete = true
 WHERE settlement_id = 'TEST-GROUP-OPEN';
SELECT pg_temp.expect_error(
  $$UPDATE core.amazon_settlements SET total_amount = 1 WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締まって取り込み終えた入金の金額を変える');
SELECT pg_temp.expect_error(
  $$DELETE FROM core.amazon_transactions WHERE transaction_key = 'TX-1'$$,
  '締まって取り込み終えた入金の取引を消す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, posted_at, total_amount)
      SELECT id, 'TX-LATE', 'Shipment', now(), 0 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN'$$,
  '締まって取り込み終えた入金に取引を足す');
SELECT pg_temp.expect_error($$DELETE FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN'$$, 'アプリが入金の記録を消す');
RESET ROLE;
SELECT pg_temp.expect_error($$DELETE FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-OPEN'$$, '管理者でも入金の記録は消せない');
SELECT pg_temp.check(
  (SELECT count(*) >= 2 FROM audit.log WHERE table_name = 'core.amazon_settlements'),
  '入金の記録は監査ログにも残る');
SET ROLE zb_backup;
SELECT pg_temp.check((SELECT count(*) >= 1 FROM core.amazon_transaction_lines), 'バックアップのロールは取引の内訳も読める');
RESET ROLE;

-- ---------- 保留された元の取引は入れない（0025_amazon_finance_skip_deferred） ----------
SET ROLE zb_app;
INSERT INTO core.amazon_settlements (settlement_id, period_start, total_amount)
  VALUES ('TEST-GROUP-DEFERRED', '2026-11-20T00:00:00Z', 0);
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, status, posted_at, total_amount)
      SELECT id, 'TX-DEF', 'Shipment', 'DEFERRED_RELEASED', now(), 0 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-DEFERRED';
  END $do$$q$, '保留された元の取引（DEFERRED_RELEASED）を入れる');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.amazon_transactions (settlement_id, transaction_key, transaction_type, status, posted_at, total_amount)
      SELECT id, 'TX-DEF2', 'Shipment', 'DEFERRED', now(), 0 FROM core.amazon_settlements WHERE settlement_id = 'TEST-GROUP-DEFERRED';
  END $do$$q$, '保留中の取引（DEFERRED）を入れる');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM core.amazon_transactions WHERE transaction_key = 'TX-1'),
  '締まって取り込み終えた入金の取引は、0025 のあとも残っている');

-- ---------- 部品の仮の単価（0026_part_provisional_cost） ----------
SET ROLE zb_app;
INSERT INTO core.part_models (category, maker, model_no, name, provisional_cost) VALUES ('gpu', 'TEST', 'PROV-COST-1', '仮の単価つき', 98000);
SELECT pg_temp.expect_error(
  $$UPDATE core.part_models SET provisional_cost = -1 WHERE model_no = 'PROV-COST-1'$$, '仮の単価がマイナス');
SELECT pg_temp.expect_error(
  $$UPDATE core.part_models SET provisional_cost = 10000001 WHERE model_no = 'PROV-COST-1'$$, '仮の単価が1000万円を超える');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT provisional_cost = 98000 FROM core.part_models WHERE model_no = 'PROV-COST-1'), '部品の型番に仮の単価を入れられる');

-- ---------- freee との接続（0027_freee_connection） ----------
SET ROLE zb_app;
BEGIN;
SET LOCAL app.actor_kind = 'user';
INSERT INTO core.freee_connections (company_id, company_name, connected_by)
  SELECT 1234567, 'テスト事業所', id FROM core.users WHERE email = 'owner@example.jp';
INSERT INTO auth.freee_tokens (connection_id, refresh_token_enc)
  SELECT id, 'v1:AAAA_bb-cc' FROM core.freee_connections WHERE company_id = 1234567;
COMMIT;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_connections (company_id, company_name, connected_by)
      SELECT 7654321, '二つめ', id FROM core.users WHERE email = 'owner@example.jp'$$,
  'freee の接続を2つ同時に持つ');
SELECT pg_temp.expect_error(
  $$UPDATE auth.freee_tokens SET refresh_token_enc = 'plain-token'$$, '暗号化していないトークンを入れる');
SELECT pg_temp.expect_error(
  $$UPDATE core.freee_connections SET status = 'disconnected' WHERE company_id = 1234567$$, '解除した時刻なしで解除にする');
UPDATE core.freee_connections SET status = 'disconnected', disconnected_at = now() WHERE company_id = 1234567;
INSERT INTO core.freee_connections (company_id, company_name, connected_by)
  SELECT 7654321, 'つなぎ直し', id FROM core.users WHERE email = 'owner@example.jp';
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM core.freee_connections WHERE status <> 'disconnected'), '解除したあとは新しくつなげる');
SELECT pg_temp.check(
  (SELECT bool_and(before IS NULL AND after IS NULL) FROM audit.log WHERE table_name = 'auth.freee_tokens'),
  'freee のトークンは監査ログに値を残さない');

-- ---------- 送料などの振り分け（0028_purchase_cost_allocation） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-ALLOC', '2026-11-10', 64900, 5900, 'cod');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
    SELECT id, 1, 'Ryzen 7 9700X', 1, 52800, 4800 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC'
    UNION ALL
    SELECT id, NULL, '代引き手数料', 1, 330, 30 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC';
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '送料などを部品に振り分けずに登録');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
      SELECT id, NULL, '送料', 1, 1100, 100, 1000 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC'$$,
  '送料の行そのものに振り分け額を持たせる');
-- 部品 3個（税抜 10,000円）に 送料 1,000円（税抜）。3個で割ると 334・333・333
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
SELECT id, 3, 'ケースファン', 3, 11000, 1000, 1000 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC'
UNION ALL
SELECT id, NULL, '送料', 1, 1100, 100, 0 FROM core.purchases WHERE supplier_order_no = 'SO-ALLOC';
CREATE TEMP VIEW alc AS
  SELECT l.id AS line_id FROM core.purchases p JOIN core.purchase_lines l ON l.purchase_id = p.id AND l.part_model_id IS NOT NULL
   WHERE p.supplier_order_no = 'SO-ALLOC';
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax, alloc_cost)
SELECT 3, line_id, 10000, 1000, 99999 FROM alc;
SELECT pg_temp.check(
  (SELECT alloc_cost = 334 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  '1個目は余りの1円を足して 334円（アプリが渡した額は使わない）');
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax)
SELECT 3, line_id, 10000, 1000 FROM alc, generate_series(1, 2);
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 1000 AND min(alloc_cost) = 333 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  'まとめて入荷しても、全部入荷すると振り分けの合計が行の額と合う');
DELETE FROM core.part_items
 WHERE id = (SELECT max(id) FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc));
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax)
SELECT 3, line_id, 10000, 1000 FROM alc;
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 1000 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  '入荷を取り消して入れ直しても、合計は行の額のまま');
UPDATE core.part_items SET box_location = 'A-01' WHERE purchase_line_id = (SELECT line_id FROM alc);
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 1000 FROM core.part_items WHERE purchase_line_id = (SELECT line_id FROM alc)),
  '棚番などを変えても振り分けた額は変わらない');
INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax, alloc_cost) VALUES (3, 'NO-LINE-ALLOC', 1, 50);
SELECT pg_temp.check(
  (SELECT alloc_cost = 0 FROM core.part_items WHERE serial_no = 'NO-LINE-ALLOC'), '仕入れのない部品には振り分けない');
RESET ROLE;

-- ---------- 仕入れの状態の2つの軸（0029_purchase_two_axis_status） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-AXIS', '2026-11-12', 11000, 1000, 'bank');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 1, 'Ryzen 7 9700X', 1, 11000, 1000 FROM core.purchases WHERE supplier_order_no = 'SO-AXIS';
CREATE TEMP VIEW axis AS SELECT id, status, paid_on, paid_source FROM core.purchases WHERE supplier_order_no = 'SO-AXIS';
INSERT INTO core.purchase_shipments (purchase_id, carrier, tracking_no) SELECT id, 'yamato', '777700001111' FROM axis;
SELECT pg_temp.check((SELECT status = 'in_transit' FROM axis), '発送を登録すると輸送中');
UPDATE core.purchase_shipments SET delivered_at = now() WHERE tracking_no = '777700001111';
SELECT pg_temp.check((SELECT status = 'arrived' FROM axis), '送り状を読むと到着済み');
UPDATE core.purchase_shipments SET delivered_at = NULL WHERE tracking_no = '777700001111';
SELECT pg_temp.check((SELECT status = 'in_transit' FROM axis), '届いたを取り消すと輸送中に戻る');
UPDATE core.purchases SET arrived_at = now() WHERE supplier_order_no = 'SO-AXIS';
SELECT pg_temp.check((SELECT status = 'arrived' FROM axis), '追跡番号がなくても「届いた」を押せば到着済み');
INSERT INTO core.part_items (part_model_id, purchase_line_id, serial_no, cost_excl_tax, cost_tax)
SELECT 1, l.id, 'AXIS-001', 10000, 1000 FROM core.purchase_lines l JOIN axis ON axis.id = l.purchase_id;
SELECT pg_temp.check((SELECT status = 'received' FROM axis), '数がそろうと在庫反映済み（到着済みより先に進む）');
SELECT pg_temp.check((SELECT paid_on IS NULL FROM axis), '振込は未払いで始まる');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchases SET paid_on = '2026-11-15' WHERE supplier_order_no = 'SO-AXIS'$$,
  '支払い済みの日付だけを入れて、どうやって分かったかを入れない');
UPDATE core.purchases SET paid_on = '2026-11-15', paid_source = 'manual' WHERE supplier_order_no = 'SO-AXIS';
SELECT pg_temp.check((SELECT paid_source = 'manual' AND status = 'received' FROM axis), '支払い済みにしてもモノの状態は変わらない');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchases SET status = 'arrived_soon' WHERE supplier_order_no = 'SO-AXIS'$$, '決まっていない状態');
RESET ROLE;

-- ---------- 届かなかった分を閉じる（0030_purchase_line_close） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-CLOSE', '2026-11-13', 34100, 3100, 'card');
-- ファン 3個（税抜 9,000）＋ケース 1個（税抜 20,000）に送料 1,000円（税抜）を振り分け済み
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax)
SELECT id, 3, 'ファン', 3, 3300, 300, 310 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE'
UNION ALL
SELECT id, 2, 'ケース', 1, 22000, 2000, 690 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE'
UNION ALL
SELECT id, NULL, '送料', 1, 1100, 100, 0 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE';
CREATE TEMP VIEW cl AS
  SELECT p.id AS purchase_id, p.status,
         (SELECT id FROM core.purchase_lines WHERE purchase_id = p.id AND description = 'ファン') AS fan,
         (SELECT id FROM core.purchase_lines WHERE purchase_id = p.id AND description = 'ケース') AS box,
         (SELECT id FROM core.purchase_lines WHERE purchase_id = p.id AND description = '送料') AS ship
    FROM core.purchases p WHERE p.supplier_order_no = 'SO-CLOSE';
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, fan, 3000, 300 FROM cl;
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET closed_qty = 3, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT fan FROM cl)$$,
  '入荷済みの分まで閉じる（3個のうち1個は入荷済み）');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET closed_qty = 1 WHERE id = (SELECT fan FROM cl)$$, '閉じる理由を入れない');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT ship FROM cl)$$,
  '送料の行を閉じる');
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT fan FROM cl);
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, fan, 3000, 300 FROM cl;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, fan, 3000, 300 FROM cl$$,
  '閉じた分は入荷できない（3個のうち1個が欠品）');
SELECT pg_temp.check(
  (SELECT sum(alloc_cost) = 310 FROM core.part_items WHERE purchase_line_id = (SELECT fan FROM cl)),
  '欠品があっても、行の送料は届いた2個に全部乗る');
SELECT pg_temp.check((SELECT status = 'partially_received' FROM cl), 'ケースが届くまでは一部在庫反映');
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'cancelled', closed_at = now() WHERE id = (SELECT box FROM cl);
SELECT pg_temp.check((SELECT status = 'received' FROM cl), '残りの行をキャンセルで閉じると在庫反映済み');
UPDATE core.purchase_lines SET closed_qty = 0, closed_reason = NULL, closed_at = NULL WHERE id = (SELECT box FROM cl);
SELECT pg_temp.check((SELECT status = 'partially_received' FROM cl), '閉じたのを戻すと一部在庫反映に戻る');
-- 1個も届かずに全部閉じたら取消
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-CLOSE-ALL', '2026-11-13', 22000, 2000, 'card');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 2, 'ケース', 1, 22000, 2000 FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE-ALL';
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'cancelled', closed_at = now()
 WHERE purchase_id = (SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE-ALL');
SELECT pg_temp.check(
  (SELECT status = 'cancelled' FROM core.purchases WHERE supplier_order_no = 'SO-CLOSE-ALL'), '1個も届かずに全部閉じたら取消');
RESET ROLE;

-- ---------- freee の口座・カードの明細（0031_freee_statements） ----------
SET ROLE zb_app;
INSERT INTO core.freee_walletables (company_id, freee_id, type, name, enabled)
VALUES (9000001, 101, 'bank_account', 'テスト銀行', true), (9000001, 202, 'credit_card', 'テストカード', true);
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'credit_card', 5001, '2026-11-20', 'expense', 12980, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202;
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'credit_card', 5002, '2026-11-21', 'income', 980, 'テストショップ 返金' FROM core.freee_walletables WHERE freee_id = 202;
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.statement_lines), 'カードは出金も入金（返金）も入る');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount)
      SELECT id, 'bank_account', 6001, '2026-11-20', 'income', 5000 FROM core.freee_walletables WHERE freee_id = 101$$,
  '銀行の入金の明細を入れる（振込人の名前が入るので読まない）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount)
      SELECT id, 'credit_card', 6002, '2026-11-20', 'income', 5000 FROM core.freee_walletables WHERE freee_id = 101$$,
  '口座の種類をごまかして、銀行の入金をカードとして入れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount)
      SELECT id, 'credit_card', 5001, '2026-11-20', 'expense', 1 FROM core.freee_walletables WHERE freee_id = 202$$,
  '同じ口座の同じ明細を二重に入れる');
SELECT pg_temp.expect_error(
  $$DELETE FROM core.statement_lines$$, 'アプリが明細を消す');
RESET ROLE;

-- ---------- 明細と仕入れの照合（0032_statement_matching） ----------
SET ROLE zb_app;
INSERT INTO core.supplier_statement_names (supplier_id, pattern) VALUES (1, 'テストショップ');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.supplier_statement_names (supplier_id, pattern) VALUES (1, 'テストショップ')$$, '同じ名前を二重に登録');
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-MATCH', '2026-11-19', 13960, 1269, 'card');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 1, 'Ryzen 7 9700X', 1, 13960, 1269 FROM core.purchases WHERE supplier_order_no = 'SO-MATCH';
UPDATE core.purchases SET paid_on = ordered_on, paid_source = 'at_order' WHERE supplier_order_no = 'SO-MATCH';
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'credit_card', 5101, '2026-11-20'::date, 'expense', 6980, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202
UNION ALL
SELECT id, 'credit_card', 5102, '2026-11-24', 'expense', 6980, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202
UNION ALL
SELECT id, 'credit_card', 5103, '2026-11-24', 'expense', 9999, 'テストショップ' FROM core.freee_walletables WHERE freee_id = 202;
CREATE TEMP VIEW mp AS SELECT id, paid_on, paid_source FROM core.purchases WHERE supplier_order_no = 'SO-MATCH';
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'matched', matched_by = 'user', matched_at = now() WHERE freee_txn_id = 5101$$,
  '仕入れを決めずに照合済みにする');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'user', matched_at = now()
     WHERE freee_txn_id = 5002$$,
  'カードの返金（入金）を仕入れの支払いとして結ぶ');
UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'user', matched_at = now()
 WHERE freee_txn_id = 5101;
SELECT pg_temp.check((SELECT paid_source = 'at_order' FROM mp), '合計に届くまでは、明細と照合した支払いにならない（発送ごとの請求の1つ目）');
UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'system', matched_at = now()
 WHERE freee_txn_id = 5102;
SELECT pg_temp.check((SELECT paid_source = 'statement' AND paid_on = '2026-11-24' FROM mp), '明細の合計が仕入れの合計になると、最後の明細の日に支払い済み');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'matched', purchase_id = (SELECT id FROM mp), matched_by = 'user', matched_at = now()
     WHERE freee_txn_id = 5103$$,
  '仕入れの合計を超えて明細を結ぶ');
UPDATE core.statement_lines SET match_status = 'unmatched', purchase_id = NULL, matched_by = NULL, matched_at = NULL WHERE freee_txn_id = 5102;
SELECT pg_temp.check((SELECT paid_source = 'at_order' AND paid_on = '2026-11-19' FROM mp), '照合を取り消すと、カード払いは注文日の支払いに戻る');
UPDATE core.statement_lines SET match_status = 'ignored', matched_by = 'user', matched_at = now() WHERE freee_txn_id = 5103;
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 FROM audit.log WHERE table_name = 'core.statement_lines' AND row_id = (SELECT id::text FROM core.statement_lines WHERE freee_txn_id = 5103)),
  '対象外にしたことが監査ログに残る');
-- ---------- 箱の容積と重さ（0033_part_box_size） ----------
SET ROLE zb_app;
UPDATE core.part_models SET box_volume_ml = 1500, box_weight_g = 350 WHERE id = 3;
SELECT pg_temp.check((SELECT box_volume_ml = 1500 AND box_weight_g = 350 FROM core.part_models WHERE id = 3), '箱の容積と重さを持てる');
SELECT pg_temp.expect_error($$UPDATE core.part_models SET box_volume_ml = 0 WHERE id = 3$$, '容積が0');
SELECT pg_temp.expect_error($$UPDATE core.part_models SET box_weight_g = -1 WHERE id = 3$$, '重さがマイナス');
RESET ROLE;

-- ---------- 輸入の買い付けと前払い（0034_import_purchases） ----------
SET ROLE zb_app;
INSERT INTO core.suppliers (name, kind) VALUES ('テスト輸入代行', 'import_agent');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.agent_prepayments (supplier_id, paid_on, amount, created_by) VALUES (1, '2026-11-01', 1000000, 1)$$,
  '輸入代行でない仕入先に前払いを記録');
INSERT INTO core.agent_prepayments (supplier_id, paid_on, amount, created_by)
SELECT id, '2026-11-01', 1000000, 1 FROM core.suppliers WHERE name = 'テスト輸入代行';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchases (supplier_id, ordered_on, total_amount, payment_method) VALUES (1, '2026-11-02', 1, 'prepaid')$$,
  '国内の仕入れを前払いで払う');
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method, kind)
SELECT id, 'IMP-1', '2026-11-02', 300000, 0, 'prepaid', 'import' FROM core.suppliers WHERE name = 'テスト輸入代行';
CREATE TEMP VIEW imp AS SELECT id, cost_confirmed_at FROM core.purchases WHERE supplier_order_no = 'IMP-1';
-- ケース 2台（20万円）とファン 10個（10万円）。国際送料 3万円、輸入消費税 3万円
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
SELECT id, 2, 'ケース', 2, 100000, 0 FROM imp UNION ALL SELECT id, 3, 'ファン', 10, 10000, 0 FROM imp;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax)
      SELECT id, NULL, '国際送料', 1, 30000, 0 FROM imp$$,
  '輸入の諸費用に種類を付けない');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, cost_kind)
SELECT id, NULL::bigint, '国際送料', 1, 30000, 0, 'intl_shipping' FROM imp UNION ALL SELECT id, NULL, '輸入消費税', 1, 30000, 0, 'import_vat' FROM imp;
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax)
SELECT 2, l.id, 100000 FROM core.purchase_lines l JOIN imp ON imp.id = l.purchase_id WHERE l.description = 'ケース';
SELECT pg_temp.check(
  (SELECT alloc_cost = 0 FROM core.part_items WHERE purchase_line_id = (SELECT l.id FROM core.purchase_lines l JOIN imp ON imp.id = l.purchase_id WHERE l.description = 'ケース')),
  '原価を確定する前に入荷した部品の振り分けは 0');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    UPDATE core.purchase_lines SET alloc_excl_tax = 30000 WHERE description = 'ケース' AND purchase_id = (SELECT id FROM imp);
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '確定する前に振り分ける');
SELECT pg_temp.expect_error($q$
  DO $do$ BEGIN
    UPDATE core.purchases SET cost_confirmed_at = now() WHERE id = (SELECT id FROM imp);
    UPDATE core.purchase_lines SET alloc_excl_tax = 60000 WHERE description = 'ケース' AND purchase_id = (SELECT id FROM imp);
    SET CONSTRAINTS ALL IMMEDIATE;
  END $do$$q$, '輸入消費税まで原価に振り分ける（諸費用は3万円なのに6万円）');
-- 確定：国際送料 3万円を ケース 24,000・ファン 6,000（容積で分けた想定）
DO $$ BEGIN
  UPDATE core.purchases SET cost_confirmed_at = now() WHERE id = (SELECT id FROM imp);
  UPDATE core.purchase_lines SET alloc_excl_tax = CASE description WHEN 'ケース' THEN 24000 ELSE 6000 END
   WHERE purchase_id = (SELECT id FROM imp) AND part_model_id IS NOT NULL;
END $$;
SELECT pg_temp.check(
  (SELECT alloc_cost = 12000 FROM core.part_items WHERE purchase_line_id = (SELECT l.id FROM core.purchase_lines l JOIN imp ON imp.id = l.purchase_id WHERE l.description = 'ケース')),
  '確定すると、先に入荷した部品にも振り分けを当て直す（24,000円を2台で）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, cost_kind)
      SELECT id, NULL, '通関手数料', 1, 5000, 0, 'customs_fee' FROM imp$$,
  '確定したあとに諸費用を足す');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_lines SET unit_price = 1 WHERE purchase_id = (SELECT id FROM imp) AND description = 'ファン'$$,
  '確定したあとに商品の単価を変える');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, cost_kind)
      SELECT id, NULL, '送料', 1, 1000, 0, 'other' FROM core.purchases WHERE supplier_order_no = 'SO-MATCH'$$,
  '国内の仕入れに諸費用の種類を付ける');
RESET ROLE;

-- ---------- freee への記帳（0035_freee_purchase_deals） ----------
SET ROLE zb_app;
INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
SELECT 'purchase', id, 9000001, 'sending', ordered_on, total_amount, true, '{}', 1 FROM core.purchases WHERE supplier_order_no = 'SO-MATCH';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
      SELECT 'purchase', id, 9000001, 'sending', ordered_on, total_amount, true, '{}', 1 FROM core.purchases WHERE supplier_order_no = 'SO-MATCH'$$,
  '同じ仕入れから取引を2つ作る');
SELECT pg_temp.expect_error(
  $$UPDATE core.freee_deals SET status = 'registered' WHERE source_id = (SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-MATCH')$$,
  'freee の取引の番号なしで登録済みにする');
UPDATE core.freee_deals SET status = 'registered', freee_deal_id = 777001, registered_at = now()
 WHERE source_id = (SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-MATCH');
SELECT pg_temp.expect_error($$DELETE FROM core.freee_deals WHERE freee_deal_id = 777001$$, '登録した取引の記録を消す');
SELECT pg_temp.expect_error($$UPDATE core.freee_deals SET amount = 1 WHERE freee_deal_id = 777001$$, '登録した取引の記録を変える');
INSERT INTO core.freee_settings (company_id, key, value, label) VALUES (9000001, 'purchase_account_item', 101, '仕入高');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_settings (company_id, key, value, label) VALUES (9000001, 'favorite', 1, 'x')$$, '決めていない設定');
RESET ROLE;

-- ---------- Amazon の入金の記帳（0036_freee_amazon_deals） ----------
SET ROLE zb_app;
INSERT INTO core.freee_settings (company_id, key, value, label) VALUES (9000001, 'amazon_sales_account', 401, '売上高');
INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
VALUES ('amazon_settlement', 1, 9000001, 'sending', '2026-11-03', 120000, false, '{}', 1);
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by)
      VALUES ('amazon_settlement', 1, 9000001, 'sending', '2026-11-03', 120000, false, '{}', 1)$$,
  '同じ入金のまとまりから取引を2つ作る');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.freee_settings WHERE key = 'amazon_sales_account'), 'Amazon の売上の科目を選べる');
RESET ROLE;

-- ---------- 前払いと輸入の記帳（0037_freee_import_deals） ----------
SET ROLE zb_app;
INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by, freee_kind, freee_deal_id, registered_at)
SELECT 'agent_prepayment', id, 9000001, 'registered', paid_on, amount, true, '{}', 1, 'transfer', 777001, now()
  FROM core.agent_prepayments ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.freee_deals WHERE freee_deal_id = 777001), '取引と振替は番号が別（同じ番号でもよい）');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by, freee_kind)
      VALUES ('agent_prepayment', 999, 9000001, 'sending', '2026-11-01', 1, true, '{}', 1, 'deal')$$,
  '前払いを振替でなく取引として記録する');
SELECT pg_temp.expect_error(
  $$UPDATE core.agent_prepayments SET amount = 1 WHERE id = (SELECT min(id) FROM core.agent_prepayments)$$,
  'freee に登録した前払いの額を変える');
RESET ROLE;

-- ---------- 在庫の評価の月の締め（0038_inventory_closes） ----------
SET ROLE zb_app;
INSERT INTO core.inventory_closes (month, values, closed_by_kind) VALUES ('2026-10-01', '{"parts": 100}', 'system');
SELECT pg_temp.expect_error($$INSERT INTO core.inventory_closes (month, values, closed_by_kind) VALUES ('2026-10-01', '{}', 'system')$$, '同じ月を2回締める');
SELECT pg_temp.expect_error($$INSERT INTO core.inventory_closes (month, values, closed_by_kind) VALUES ('2026-11-15', '{}', 'system')$$, '月の途中の日で締める');
SELECT pg_temp.expect_error($$UPDATE core.inventory_closes SET values = '{"parts": 1}' WHERE month = '2026-10-01'$$, '締めた月の評価を変える');
SELECT pg_temp.expect_error($$DELETE FROM core.inventory_closes WHERE month = '2026-10-01'$$, '締めた月を消す');
RESET ROLE;

-- ---------- Gmail から仕入れの下書き（0039_gmail_purchase_import） ----------
SET ROLE zb_app;
INSERT INTO core.gmail_connections (email, connected_by) VALUES ('shiire@example.jp', 1);
SELECT pg_temp.expect_error($$INSERT INTO core.gmail_connections (email, connected_by) VALUES ('other@example.jp', 1)$$, 'Gmail を2つつなぐ');
SELECT pg_temp.expect_error(
  $$INSERT INTO auth.gmail_tokens (connection_id, refresh_token_enc) SELECT id, '1//plain-token' FROM core.gmail_connections$$,
  'リフレッシュトークンを暗号化せずに入れる');
INSERT INTO core.gmail_messages (message_id, connection_id, result, detail) SELECT '18c2f0a1b2c3d4e5', id, 'not_order', '注文確認メールではない' FROM core.gmail_connections;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.gmail_messages (message_id, connection_id, result) SELECT '18c2f0a1b2c3d4e5', id, 'not_order' FROM core.gmail_connections$$,
  '同じメールを二度記録する');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.gmail_messages (message_id, connection_id, result) SELECT '18c2f0a1b2c3d4e6', id, 'draft' FROM core.gmail_connections$$,
  '下書きを作ったのに下書きの番号がない');
RESET ROLE;

-- ---------- 発送・配達のメール（0040_purchase_mail_events） ----------
SET ROLE zb_app;
INSERT INTO core.gmail_messages (message_id, connection_id, result, detail) SELECT '18c2f0a1b2c3d4f0', id, 'shipping', '発送の知らせ' FROM core.gmail_connections;
INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at)
  VALUES ('18c2f0a1b2c3d4f0', 'dospara', 'ドスパラ', 'EC0000000001', 'shipped', 'yamato', '111122223333', now()),
         ('18c2f0a1b2c3d4f0', 'dospara', 'ドスパラ', 'EC0000000001', 'shipped', 'yamato', '111122224444', now());
INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
  VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '249-0000001-0000001', 'delivered', now());
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'dospara', 'ドスパラ', 'EC0000000002', 'shipped', now())$$,
  '追跡番号のない発送');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '249-0000001-0000002', 'delivered', 'yamato', '111122225555', now())$$,
  '配達済みに追跡番号を持たせる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '249-0000001-0000001', 'delivered', now())$$,
  '同じメールの同じ知らせを二度入れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4f0', 'amazon', 'Amazon', '山田太郎', 'delivered', now())$$,
  '注文番号の形でない文字を入れる');
SELECT pg_temp.expect_error(
  $$UPDATE core.purchase_mail_events SET status = 'applied' WHERE order_no = '249-0000001-0000001'$$,
  '仕入れを決めずに反映済みにする');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, occurred_at)
    VALUES ('18c2f0a1b2c3d4ff', 'amazon', 'Amazon', '249-0000001-0000003', 'delivered', now())$$,
  '読んだ記録のないメールの知らせ');
RESET ROLE;

-- ---------- 経費の区分とルール（0041_expense_categories） ----------
SET ROLE zb_app;
SELECT pg_temp.check((SELECT count(*) = 10 FROM core.expense_categories WHERE active), '経費の区分が10個入っている');
INSERT INTO core.expense_rules (pattern, category_id) SELECT 'GOOGLE*W', id FROM core.expense_categories WHERE name = '通信費';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.expense_rules (pattern, category_id) SELECT 'GOOGLE*W', id FROM core.expense_categories WHERE name = '雑費'$$,
  '同じ名前のルールを二重に作る');
INSERT INTO core.statement_lines (walletable_id, walletable_type, freee_txn_id, txn_date, entry_side, amount, description)
SELECT id, 'bank_account', 7001, '2026-11-25', 'expense', 1360, 'デビット1 000001 GOOGLE*W' FROM core.freee_walletables WHERE freee_id = 101;
UPDATE core.statement_lines SET match_status = 'expense', matched_by = 'system', matched_at = now(),
       expense_category_id = (SELECT id FROM core.expense_categories WHERE name = '通信費')
 WHERE freee_txn_id = 7001;
SELECT pg_temp.check((SELECT match_status = 'expense' FROM core.statement_lines WHERE freee_txn_id = 7001), 'デビットの出金に経費の区分を付ける');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'expense', matched_by = 'user', matched_at = now() WHERE freee_txn_id = 5001$$,
  '区分なしで経費にする');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET match_status = 'expense', matched_by = 'user', matched_at = now(),
           expense_category_id = (SELECT id FROM core.expense_categories WHERE name = '雑費') WHERE freee_txn_id = 5002$$,
  '入金（返金）の明細を経費にする');
SELECT pg_temp.expect_error(
  $$UPDATE core.statement_lines SET expense_category_id = (SELECT id FROM core.expense_categories WHERE name = '雑費') WHERE freee_txn_id = 5001$$,
  '未照合のまま区分だけ付ける');
SELECT pg_temp.expect_error($$DELETE FROM core.expense_categories WHERE name = '雑費'$$, '区分を消す（使わなくするだけ）');
RESET ROLE;

-- ---------- 手入力の経費（0042_manual_expenses） ----------
SET ROLE zb_app;
INSERT INTO core.manual_expenses (spent_on, category_id, amount, memo, created_by)
SELECT '2026-12-05', id, 50000, '外注A', (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.expense_categories WHERE name = '外注費';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.manual_expenses), '手入力の経費を入れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.manual_expenses (spent_on, category_id, amount, created_by)
    SELECT '2026-12-05', id, 0, (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.expense_categories WHERE name = '雑費'$$,
  '0円の経費');
SELECT pg_temp.expect_error(
  $$UPDATE core.manual_expenses SET amount = 1$$,
  '手入力の経費を書き換える（消して入れ直す）');
DELETE FROM core.manual_expenses WHERE memo = '外注A';
RESET ROLE;

-- ---------- 部品の販売（0043_part_sales） ----------
SET ROLE zb_app;
INSERT INTO core.suppliers (name, kind) VALUES ('テスト別ブランド', 'partner');
INSERT INTO core.part_items (part_model_id, cost_excl_tax, notes) VALUES
  ((SELECT id FROM core.part_models WHERE model_no = 'PROV-COST-1'), 10000, 'SALE-TEST-1'),
  ((SELECT id FROM core.part_models WHERE model_no = 'PROV-COST-1'), 10000, 'SALE-TEST-2');
INSERT INTO core.part_sales (partner_id, sold_on, fee_amount, created_by)
SELECT id, '2026-12-10', 440, (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.suppliers WHERE name = 'テスト別ブランド';
INSERT INTO core.part_sale_items (sale_id, part_item_id)
SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-1';
SELECT pg_temp.check((SELECT status = 'sold' FROM core.part_items WHERE notes = 'SALE-TEST-1'), '販売に入れた部品は在庫から外れる');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_sale_items (sale_id, part_item_id)
    SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-1'$$,
  '同じ部品を二度売る');
DELETE FROM core.part_sale_items WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'SALE-TEST-1');
SELECT pg_temp.check((SELECT status = 'in_stock' FROM core.part_items WHERE notes = 'SALE-TEST-1'), '下書きから外すと在庫に戻る');
INSERT INTO core.part_sale_items (sale_id, part_item_id)
SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-2';
UPDATE core.part_sale_items SET price = 10000, cost = 10000 WHERE sale_id = (SELECT max(id) FROM core.part_sales);
SELECT pg_temp.expect_error(
  $$UPDATE core.part_sales SET status = 'confirmed', confirmed_at = now(), subtotal = 10000, tax = 1000, total = 11000
     WHERE id = (SELECT max(id) FROM core.part_sales)$$,
  '請求額が小計＋税＋振込手数料と合わない');
UPDATE core.part_sales SET status = 'confirmed', confirmed_at = now(), subtotal = 10000, tax = 1000, total = 11440
 WHERE id = (SELECT max(id) FROM core.part_sales);
SELECT pg_temp.expect_error(
  $$DELETE FROM core.part_sale_items WHERE sale_id = (SELECT max(id) FROM core.part_sales)$$,
  '確定した販売の部品を外す');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.part_sale_items (sale_id, part_item_id)
    SELECT (SELECT max(id) FROM core.part_sales), id FROM core.part_items WHERE notes = 'SALE-TEST-1'$$,
  '確定した販売に部品を足す');
UPDATE core.part_sale_items SET returned_at = now() WHERE sale_id = (SELECT max(id) FROM core.part_sales);
UPDATE core.part_sales SET status = 'cancelled', cancelled_at = now() WHERE id = (SELECT max(id) FROM core.part_sales);
SELECT pg_temp.check((SELECT status = 'in_stock' FROM core.part_items WHERE notes = 'SALE-TEST-2'), '取り消すと在庫に戻る');
SELECT pg_temp.expect_error(
  $$UPDATE core.part_sales SET paid_on = '2026-12-11' WHERE id = (SELECT max(id) FROM core.part_sales)$$,
  '取り消した販売に入金日を入れる');
RESET ROLE;

-- ---------- 自社用の部品の払い出し（0044_internal_parts） ----------
SET ROLE zb_app;
INSERT INTO core.part_items (part_model_id, cost_excl_tax, notes) VALUES
  ((SELECT id FROM core.part_models WHERE model_no = 'PROV-COST-1'), 30000, 'INTERNAL-TEST-1');
INSERT INTO core.internal_assets (name, purpose, location, created_by)
VALUES ('テストサーバー1号機', 'ローカルLLM', '事務所の棚A', (SELECT id FROM core.users WHERE email = 'owner@example.jp'));
SELECT pg_temp.expect_error(
  $$INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, created_by)
    SELECT id, '2026-12-10', 30000, 'テスト', (SELECT id FROM core.expense_categories WHERE name = '消耗品費'),
           (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'$$,
  '機器にも付けず、置き場所もない払い出し');
INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, asset_id, created_by)
SELECT id, '2026-12-10', 30000, 'ローカルLLM用', (SELECT id FROM core.expense_categories WHERE name = '消耗品費'),
       (SELECT id FROM core.internal_assets WHERE name = 'テストサーバー1号機'), (SELECT id FROM core.users WHERE email = 'owner@example.jp')
  FROM core.part_items WHERE notes = 'INTERNAL-TEST-1';
SELECT pg_temp.check((SELECT status = 'transferred' AND asset_class = 'internal_use' FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'),
  '払い出すと在庫から外れ、自社用になる');
SELECT pg_temp.expect_error(
  $$UPDATE core.internal_assets SET retired_at = now() WHERE name = 'テストサーバー1号機'$$,
  '部品が付いている機器を引退にする');
SELECT pg_temp.expect_error(
  $$UPDATE core.internal_parts SET cost = 1 WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1')$$,
  '払い出したときの原価を書き換える');
UPDATE core.internal_parts SET returned_at = now() WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1');
SELECT pg_temp.check((SELECT status = 'in_stock' AND asset_class = 'parts_inventory' FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'),
  '在庫に戻すと販売用の在庫に戻る');
INSERT INTO core.internal_parts (part_item_id, issued_on, cost, purpose, expense_category_id, location, created_by)
SELECT id, '2026-12-10', 30000, '予備', (SELECT id FROM core.expense_categories WHERE name = '消耗品費'), '棚B',
       (SELECT id FROM core.users WHERE email = 'owner@example.jp') FROM core.part_items WHERE notes = 'INTERNAL-TEST-1';
UPDATE core.internal_parts SET disposed_on = '2026-12-11', disposal_kind = 'scrapped', disposal_reason = '故障'
 WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1') AND returned_at IS NULL;
SELECT pg_temp.check((SELECT status = 'scrapped' FROM core.part_items WHERE notes = 'INTERNAL-TEST-1'), '廃棄すると部品も廃棄になる');
SELECT pg_temp.expect_error(
  $$UPDATE core.internal_parts SET location = '棚C' WHERE part_item_id = (SELECT id FROM core.part_items WHERE notes = 'INTERNAL-TEST-1') AND returned_at IS NULL$$,
  '廃棄した部品を動かす');
RESET ROLE;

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

-- ---------- GPU の見張り（0046_ai_worker_gpu） ----------
SET ROLE zb_app;
UPDATE core.ai_workers SET last_gpu_share = 0.5 WHERE name = 'zc-llm01';
SELECT pg_temp.expect_error($$UPDATE core.ai_workers SET last_gpu_share = 1.5 WHERE name = 'zc-llm01'$$, 'GPU に載っている割合が1を超える');
RESET ROLE;

-- ---------- 書類の読み取り（0047_document_ai_read） ----------
SET ROLE zb_app;
SELECT pg_temp.expect_error(
  $$UPDATE core.documents SET ai_fields = ARRAY['storage_uri'] WHERE id = (SELECT min(id) FROM core.documents)$$,
  'AI が入れた項目に、決まっていない名前を入れる');
RESET ROLE;

-- ---------- 読めなかったショップのメールの読み取り（0048_order_mail_ai_read） ----------
SET ROLE zb_app;
INSERT INTO core.gmail_messages (message_id, connection_id, result, detail, shop)
SELECT '18c2f0a1b2c3d4f9', id, 'error', '読めない', 'ソフマップ' FROM core.gmail_connections;
SELECT pg_temp.check((SELECT id IS NOT NULL FROM core.gmail_messages WHERE message_id = '18c2f0a1b2c3d4f9'), 'メールの記録に番号が付く（アプリの役割でも入れられる）');
SELECT pg_temp.check((SELECT count(*) = count(id) FROM core.gmail_messages), '前からある記録にも番号が付いている');
-- 0090 から、決まったショップ以外のメールも AI が読むので、ショップの名前は空でなければよい
SELECT pg_temp.expect_error(
  $$UPDATE core.gmail_messages SET shop = '  ' WHERE message_id = '18c2f0a1b2c3d4f9'$$,
  'メールのショップを空白にする');
RESET ROLE;

-- ---------- ローカルLLMが読んだ発送の知らせ（0049_mail_event_by_ai） ----------
SET ROLE zb_app;
INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at, by_ai)
VALUES ('18c2f0a1b2c3d4f9', 'sofmap', 'ソフマップ', '12345678', 'shipped', 'sagawa', '333344445555', now(), true);
SELECT pg_temp.check((SELECT by_ai FROM core.purchase_mail_events WHERE tracking_no = '333344445555'), 'ローカルLLMが読んだ知らせに印が付く');
SELECT pg_temp.check((SELECT bool_and(NOT by_ai) FROM core.purchase_mail_events WHERE tracking_no <> '333344445555' OR tracking_no IS NULL), '決まった形で読んだ知らせは印なし');
RESET ROLE;

-- ---------- 自社の情報（0050_company_profile） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.company_profile (name, postal_code, invoice_reg_no, updated_by)
VALUES ('テスト商会', '100-0001', 'T1234567890123', (SELECT id FROM core.users WHERE email = 'owner@example.jp'));
SELECT pg_temp.expect_error(
  $$INSERT INTO core.company_profile (id, name, updated_by) VALUES (2, 'x', (SELECT id FROM core.users WHERE email = 'owner@example.jp'))$$,
  '自社の情報を2つ作る');
SELECT pg_temp.expect_error($$UPDATE core.company_profile SET invoice_reg_no = 'T123'$$, 'インボイスの登録番号の形がちがう');
SELECT pg_temp.expect_error($$UPDATE core.company_profile SET postal_code = '1000001'$$, '郵便番号の形がちがう');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) >= 1 FROM audit.log WHERE table_name = 'core.company_profile'), '自社の情報を変えた記録が残る');

-- ---------- 仕入れの明細の「自社用」の印（0051_purchase_line_internal） ----------
SET ROLE zb_app;
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_line_internal (purchase_line_id, purpose, expense_category_id, asset_id, location, created_by)
    SELECT (SELECT min(id) FROM core.purchase_lines), '用途', (SELECT min(id) FROM core.expense_categories), NULL, NULL,
           (SELECT id FROM core.users WHERE email = 'owner@example.jp')$$,
  '自社用の印に行き先（機器か置き場所）がない');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.purchase_line_internal (purchase_line_id, purpose, expense_category_id, location, created_by)
    SELECT (SELECT min(id) FROM core.purchase_lines), '', (SELECT min(id) FROM core.expense_categories), '棚A',
           (SELECT id FROM core.users WHERE email = 'owner@example.jp')$$,
  '自社用の印に用途がない');
RESET ROLE;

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

-- ---------- Amazon 広告 API（0054_amazon_ads） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ads_connections (profile_id, connected_by) SELECT '1234567890', id FROM core.users WHERE email = 'owner@example.jp';
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ads_connections (connected_by) SELECT id FROM core.users WHERE email = 'owner@example.jp'$$,
  '広告 API の接続を2つ作る');
SELECT pg_temp.expect_error(
  $$INSERT INTO auth.ads_tokens (connection_id, refresh_token_enc) SELECT id, 'Atzr|plain' FROM core.ads_connections$$,
  '広告 API のトークンを暗号化せずに入れる');
INSERT INTO core.ad_campaigns (campaign_id, name) VALUES ('9001', 'テスト');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ('2026-12-01', '9001', 1, 0, -5, 0, 0, 0)$$,
  '広告費がマイナス');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.ad_report_requests (report_id, start_date, end_date) VALUES ('rep-0000-0001', '2026-10-01', '2026-12-01')$$,
  'レポートの範囲が31日を超える');
SELECT pg_temp.expect_error($$INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_ads_x', 'manual')$$, '決まっていない読み込みの種類');
INSERT INTO core.integration_runs (kind, mode) VALUES ('amazon_ads', 'manual');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 機種の種類：PC と部品の出品（0055_sku_kind） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.check((SELECT bool_and(kind = 'pc') FROM core.skus), '前からある機種は PC');
SELECT pg_temp.expect_error($$UPDATE core.skus SET kind = 'bundle' WHERE code = (SELECT min(code) FROM core.skus)$$, '機種の種類に決まっていない値');
SELECT pg_temp.expect_error(
  $$UPDATE core.skus SET kind = 'parts' WHERE id = (SELECT sku_id FROM core.units LIMIT 1)$$,
  '個体のある機種を部品の出品に切り替える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 個人情報の窓口（0056_pii_window） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.conversations (channel, mailbox, external_thread_id, reply_due_at)
VALUES ('gmail', 'support@', 'pii-window-thread', now() + interval '24 hours');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.conversations (channel, external_thread_id, subject) VALUES ('gmail', 'pii-window-2', '件名')$$,
  '会話の件名を core に平文で置く');
INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash)
SELECT id, '\x01'::bytea, '\x02'::bytea, '\x03'::bytea FROM core.conversations WHERE external_thread_id = 'pii-window-thread';
INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id)
SELECT id, 'in', 'customer', 'received', 'pii-window-msg' FROM core.conversations WHERE external_thread_id = 'pii-window-thread';
INSERT INTO pii.message_bodies (message_id, body_enc) SELECT id, '\x04'::bytea FROM core.messages WHERE external_message_id = 'pii-window-msg';
SELECT pg_temp.check((SELECT count(*) = 1 FROM pii.conversation_headers h JOIN core.conversations c ON c.id = h.conversation_id
  WHERE c.external_thread_id = 'pii-window-thread'), '個人情報の窓口は会話・件名・本文を入れられる');
SELECT pg_temp.expect_error($$DELETE FROM core.messages WHERE external_message_id = 'pii-window-msg'$$, '個人情報の窓口がメッセージを消す');
SELECT pg_temp.expect_error($$UPDATE core.units SET status = status$$, '個人情報の窓口が業務データ（個体）を書き換える');
RESET app.actor_kind;
RESET ROLE;
SET ROLE zb_app;
SELECT pg_temp.expect_error($$SELECT * FROM pii.conversation_headers$$, 'アプリ本体が会話の件名・相手を読む');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.conversations WHERE external_thread_id = 'pii-window-thread'),
  'アプリ本体は会話（件名なし）を読める');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT count(*) = 1 AND bool_and(after IS NULL AND before IS NULL AND 'subject_enc' = ANY (changed_columns))
     FROM audit.log WHERE table_name = 'pii.conversation_headers'),
  '件名・相手は監査ログに列名だけ残す（値は残さない）');

-- ---------- 受信箱の取り込み（0057_gmail_inbox） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('1c00000000000001', 'skipped', 'shop');
INSERT INTO core.inbox_mails (gmail_id, result, message_id)
SELECT '1c00000000000002', 'imported', id FROM core.messages WHERE external_message_id = 'pii-window-msg';
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('1c00000000000003', 'skipped', '件名つき')$$,
  '取り込まなかった理由に決まっていない言葉');
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result) VALUES ('1c00000000000004', 'imported')$$,
  '取り込んだのにメッセージがない');
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('not-a-gmail-id', 'skipped', 'shop')$$,
  'Gmail の ID の形でない');
SELECT pg_temp.expect_error(
  $$INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id)
    SELECT conversation_id, 'in', 'customer', 'received', external_message_id FROM core.messages WHERE external_message_id = 'pii-window-msg'$$,
  '同じメールを2回メッセージにする');
SELECT pg_temp.expect_error($$UPDATE core.inbox_mails SET result = 'skipped'$$, '個人情報の窓口が読んだ記録を書き換える');
RESET app.actor_kind;
RESET ROLE;
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.integration_runs (kind, mode) VALUES ('gmail_inbox', 'scheduled');
RESET app.actor_kind;
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.inbox_mails WHERE gmail_id LIKE '1c%'), 'アプリ本体は読んだ記録を見られる');
SELECT pg_temp.expect_error($$INSERT INTO core.inbox_mails (gmail_id, result, skip_reason) VALUES ('1c00000000000005', 'skipped', 'shop')$$,
  'アプリ本体が読んだ記録を作る');
RESET ROLE;

-- ---------- 広告の実績の種類（0058_ad_report_product） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_report_requests (report_id, start_date, end_date) VALUES ('rep-schema-sp-01', '2026-12-01', '2026-12-14');
INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product) VALUES ('rep-schema-sd-01', '2026-12-01', '2026-12-14', 'sd');
SELECT pg_temp.check((SELECT ad_product = 'sp' FROM core.ad_report_requests WHERE report_id = 'rep-schema-sp-01'), '前からのレポートは SP');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product) VALUES ('rep-schema-xx-01', '2026-12-01', '2026-12-14', 'dsp')$$,
  '広告の種類に SP・SB・SD 以外');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 広告の中身（0059_ad_structure） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state) VALUES ('99000001', 'sp', 'スキーマ テスト', 'ENABLED');
INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ('99100001', '99000001', 'sp', 'グループ', 'ENABLED', 50);
INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins) VALUES ('99200001', '99100001', '99000001', 'sp', 'ENABLED', '{B0TESTAAA1}');
INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, expression, state, bid)
VALUES ('99300001', '99000001', '99100001', 'sp', 'ad_group', 'keyword', 'ゲーミングpc', 'ENABLED', 60);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_targets (target_id, campaign_id, ad_product, level, target_type, expression, state) VALUES ('99300002', '99000001', 'sp', 'ad_group', 'keyword', 'x', 'ENABLED')$$,
  '広告グループのターゲットに広告グループがない');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_targets (target_id, campaign_id, ad_product, level, target_type, expression, state, bid) VALUES ('99300003', '99000001', 'sp', 'campaign', 'keyword', 'x', 'ENABLED', -1)$$,
  '入札額がマイナス');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state) VALUES ('99100002', '99000099', 'sp', 'x', 'ENABLED')$$,
  '写していないキャンペーンの広告グループ');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state) VALUES ('99200002', '99100001', '99000001', 'sp', 'enabled')$$,
  '状態が大文字でない');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 広告の変更案（0060_ad_change_proposals） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason)
VALUES ('budget', 'sp', '99000001', 1000, 1200, 'テストの案');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES ('budget', 'sp', '99000001', 1000, 1300, '2つ目')$$,
  '同じキャンペーンの予算の案が2つ');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES ('budget', 'sd', '99000001', 1000, 1000, '同じ額')$$,
  '予算が変わらない案');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason) VALUES ('keyword_add', 'sp', '99000001', 'キーワードなし')$$,
  'キーワードのないキーワード追加の案');
SELECT pg_temp.expect_error($$UPDATE core.ad_change_proposals SET status = 'applied', applied_at = now() WHERE campaign_id = '99000001'$$,
  'だれが決めたかなしに反映済み');
UPDATE core.ad_change_proposals SET status = 'rejected', decided_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), decided_at = now() WHERE campaign_id = '99000001';
SELECT pg_temp.expect_error($$UPDATE core.ad_change_proposals SET status = 'proposed', decided_by = NULL, decided_at = NULL WHERE campaign_id = '99000001'$$,
  '見送った案を戻す');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_change_proposals WHERE campaign_id = '99000001'$$, '変更案を消す');
SELECT pg_temp.check((SELECT value = '80'::jsonb FROM core.settings WHERE key = 'ads_target_acos_ratio_pct'), '目標 ACOS の割合は最初 80%');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) >= 2 FROM audit.log WHERE table_name = 'core.ad_change_proposals'), '変更案は監査ログに残る');

-- ---------- キーワード・検索語句の実績（0061_ad_detail_reports） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product, report_kind) VALUES ('rep-schema-st-01', '2026-12-01', '2026-12-14', 'sp', 'search_terms');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_report_requests (report_id, start_date, end_date, report_kind) VALUES ('rep-schema-xx-02', '2026-12-01', '2026-12-14', 'keywords')$$,
  'レポートの種類が決まっていない言葉');
INSERT INTO core.ad_search_term_stats (ad_product, period_start, period_end, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
VALUES ('sp', '2026-12-01', '2026-12-14', '99000001', 'ゲーミングpc', 'ゲーミングpc 安い', 10, 1, 60, 0, 0, 0);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_search_term_stats (ad_product, period_start, period_end, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
  VALUES ('sd', '2026-12-01', '2026-12-14', '99000001', 'x', 'y', 0, 0, 0, 0, 0, 0)$$, 'SD の検索語句');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_target_stats (ad_product, period_start, period_end, campaign_id, target_text, impressions, clicks, cost, sales, orders, units)
  VALUES ('sp', '2026-12-14', '2026-12-01', '99000001', 'x', 0, 0, 0, 0, 0, 0)$$, '期間の終わりが始まりより前');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_target_stats (ad_product, period_start, period_end, campaign_id, target_text, impressions, clicks, cost, sales, orders, units)
  VALUES ('sp', '2026-12-01', '2026-12-14', '99000001', 'x', 0, 0, -1, 0, 0, 0)$$, '広告費がマイナス');
DELETE FROM core.ad_search_term_stats WHERE campaign_id = '99000001';
RESET app.actor_kind;
RESET ROLE;

-- ---------- 新しい広告の下書き（0062_ad_campaign_drafts） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
SELECT 'sp', 'auto', 'スキーマ テスト', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ テスト'), '広告の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
  SELECT 'sp', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'キーワードのない SP マニュアル');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 99, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '予算が100円未満');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, '[{"keyword":"a","matchType":"EXACT","bid":null}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'オートにキーワード');
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET status = 'created', decided_by = created_by, decided_at = now() WHERE name = 'スキーマ テスト'$$,
  'キャンペーンなどの ID なしに作成済み');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_campaign_drafts WHERE name = 'スキーマ テスト'$$, '広告の下書きを消す');
UPDATE core.ad_campaign_drafts SET status = 'discarded', decided_by = created_by, decided_at = now() WHERE name = 'スキーマ テスト';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET name = '変える' WHERE name = 'スキーマ テスト'$$, '破棄した下書きを変える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- SD の下書き（0063_ad_drafts_sd） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, sd_targets, created_by)
SELECT 'sd', 'manual', 'スキーマ SD', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00030', '[{"kind":"views_exact","lookback":30}]', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SD'), 'SD の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sd_targets, created_by)
  SELECT 'sd', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"kind":"views_exact"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '狙い方のない SD');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, created_by)
  SELECT 'sd', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00020', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ターゲットのない SD');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00020', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SP に SD の狙い方');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '1' WHERE name = 'スキーマ SD';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET sd_targets = '[{"kind":"views_similar","lookback":30}]' WHERE name = 'スキーマ SD'$$, '作り始めた SD のターゲットを変える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- SB の下書き（0064_ad_drafts_sb） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
SELECT 'sb', 'manual', 'スキーマ SB', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"ゲーミングpc","matchType":"EXACT","bid":null}]',
       'video', 'ENTITYTEST1', 'テストブランド', 'amzn1.assetlibrary.asset1.test', 'version_v1', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SB'), 'SB 動画の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'video', 'E1', 'B', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '動画のない SB');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, 'video', 'E1', 'B', 'a1', 'v1', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'キーワードのない SB');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'brand_video', 'E1', 'B', 'a1', 'v1', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ロゴ・見出し・ストアのないブランド動画');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, logo_asset_id, logo_asset_version, headline, landing_url, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'brand_video', 'E1', 'B', 'a1', 'v1', 'l1', 'v1', '見出し', 'https://example.com/stores/x', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ストアの URL が Amazon でない');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, brand_name, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, 'B', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SP に SB のブランド');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '2' WHERE name = 'スキーマ SB';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET video_asset_id = 'other' WHERE name = 'スキーマ SB'$$, '作り始めた SB の動画を変える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- SB のコレクション・ストアスポットライト（0065_ad_drafts_sb_more） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, sb_asins, landing_type, created_by)
SELECT 'sb', 'manual', 'スキーマ SBコレクション', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"pc","matchType":"EXACT","bid":null}]',
       'collection_manual', 'E1', 'B', '["B0TEST0001","B0TEST0002","B0TEST0003"]', 'ASIN_LIST', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SBコレクション'), 'SB コレクションの下書きを作れる（動画なし）');
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, logo_asset_id, logo_asset_version, headline, landing_url, sb_cards, created_by)
SELECT 'sb', 'manual', 'スキーマ SBスポットライト', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"pc","matchType":"EXACT","bid":null}]',
       'spotlight', 'E1', 'B', 'l1', 'v1', '見出し', 'https://www.amazon.co.jp/stores/page/A',
       '[{"asin":"B0TEST0001","headline":"a","url":"https://www.amazon.co.jp/stores/page/B"},{"asin":"B0TEST0002","headline":"b","url":"https://www.amazon.co.jp/stores/page/C"},{"asin":"B0TEST0003","headline":"c","url":"https://www.amazon.co.jp/stores/page/D"}]',
       (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SBスポットライト'), 'SB ストアスポットライトの下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, sb_asins, landing_type, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'collection_manual', 'E1', 'B', '["B0TEST0001","B0TEST0002"]', 'ASIN_LIST', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ASIN が3件未満のコレクション');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, sb_asins, landing_type, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'collection_manual', 'E1', 'B', '["B0TEST0001","B0TEST0002","B0TEST0003"]', 'STORE', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'ストア行きなのに URL のないコレクション');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, logo_asset_id, logo_asset_version, headline, landing_url, sb_cards, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'spotlight', 'E1', 'B', 'l1', 'v1', 'h', 'https://www.amazon.co.jp/stores/page/A', '[{"asin":"B0TEST0001","headline":"a","url":"u"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'カードが3つないストアスポットライト');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, sb_format, brand_entity_id, brand_name, video_asset_id, video_asset_version, created_by)
  SELECT 'sb', 'manual', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '[{"keyword":"a","matchType":"EXACT","bid":null}]', 'collection_auto', 'E1', 'B', 'a1', 'v1', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'コレクションに動画');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sb_asins, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 60, '["B0TEST0001"]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SP に SB の ASIN');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '3' WHERE name = 'スキーマ SBコレクション';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET sb_asins = '["B0TEST0001","B0TEST0002","B0TEST0009"]' WHERE name = 'スキーマ SBコレクション'$$, '作り始めた SB の ASIN を変える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 受信箱の返信（0066_inbox_reply_send） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.conversations (channel, mailbox, external_thread_id) VALUES ('gmail', 'support@example.jp', 'schematest-reply');
INSERT INTO core.messages (conversation_id, direction, author_kind, status, external_message_id)
SELECT id, 'in', 'customer', 'received', 'schemareplyin01' FROM core.conversations WHERE external_thread_id = 'schematest-reply';
INSERT INTO pii.message_bodies (message_id, body_enc) SELECT id, '\x00'::bytea FROM core.messages WHERE external_message_id = 'schemareplyin01';
INSERT INTO core.messages (conversation_id, direction, author_kind, status)
SELECT id, 'out', 'staff', 'draft' FROM core.conversations WHERE external_thread_id = 'schematest-reply';
INSERT INTO pii.message_bodies (message_id, body_enc)
SELECT m.id, '\x01'::bytea FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'schematest-reply' AND m.direction = 'out';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'schematest-reply' AND m.status = 'draft'), '返信の下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.messages (conversation_id, direction, author_kind, status)
  SELECT id, 'out', 'staff', 'draft' FROM core.conversations WHERE external_thread_id = 'schematest-reply'$$, '1つの会話に書きかけの返信を2つ');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'approved'
  WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply')$$, '承認した人なしに承認済み');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'sent', approved_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), approved_at = now()
  WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply')$$, '送った時刻なしに送信済み');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'discarded' WHERE external_message_id = 'schemareplyin01'$$, '届いたメッセージを変える');
SELECT pg_temp.expect_error($$UPDATE pii.message_bodies SET body_enc = '\x02' WHERE message_id = (SELECT id FROM core.messages WHERE external_message_id = 'schemareplyin01')$$, '届いたメッセージの本文を変える');
UPDATE core.messages SET status = 'sent', approved_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), approved_at = now(), sent_at = now(),
       rfc822_message_id = '<schema.test.1@example.jp>'
 WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply');
SELECT pg_temp.expect_error($$UPDATE pii.message_bodies SET body_enc = '\x03'
  WHERE message_id = (SELECT m.id FROM core.messages m JOIN core.conversations c ON c.id = m.conversation_id WHERE c.external_thread_id = 'schematest-reply' AND m.direction = 'out')$$, '送った返信の本文を変える');
SELECT pg_temp.expect_error($$UPDATE core.messages SET status = 'discarded'
  WHERE direction = 'out' AND conversation_id = (SELECT id FROM core.conversations WHERE external_thread_id = 'schematest-reply')$$, '送った返信を変える');
SELECT pg_temp.expect_error($$DELETE FROM core.messages WHERE external_message_id = 'schemareplyin01'$$, 'メッセージを消す');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 受信箱の署名（0067_inbox_signatures） ----------
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.settings WHERE key IN ('inbox.signature.gmail', 'inbox.signature.amazon') AND jsonb_typeof(value) = 'string'), '受信箱の署名の設定がある');

-- ---------- 営業メールの除外（0068_inbox_sales_filter） ----------
SET ROLE zb_pii;
SET app.actor_kind = 'system';
INSERT INTO core.conversations (channel, mailbox, external_thread_id, status, spam_reason, spam_source)
VALUES ('gmail', 'info@example.jp', 'schematest-sales', 'spam', 'ルール：配信停止の案内があるメール', 'rule');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.conversations WHERE external_thread_id = 'schematest-sales'), 'ルールで除外した会話を作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id, status, spam_reason) VALUES ('gmail', 'schematest-sales2', 'spam', '理由')$$, 'だれが決めたかのない迷惑メール');
SELECT pg_temp.expect_error($$INSERT INTO core.conversations (channel, external_thread_id, spam_source) VALUES ('gmail', 'schematest-sales3', 'ai')$$, '受信箱の会話に除外の出どころ');
SELECT pg_temp.expect_error($$UPDATE core.conversations SET spam_reason = repeat('あ', 61) WHERE external_thread_id = 'schematest-sales'$$, '長すぎる除外の理由（文面を入れない）');
INSERT INTO pii.inbox_senders (counterpart_hash, verdict) VALUES (decode(repeat('ab', 32), 'hex'), 'allow');
SELECT pg_temp.check((SELECT count(*) = 1 FROM pii.inbox_senders WHERE verdict = 'allow'), '送り主を覚えられる');
SELECT pg_temp.expect_error($$INSERT INTO pii.inbox_senders (counterpart_hash, verdict) VALUES (decode('ab', 'hex'), 'block')$$, '形のちがう送り主のハッシュ');
RESET app.actor_kind;
RESET ROLE;
SET ROLE zb_app;
SELECT pg_temp.expect_error($$SELECT count(*) FROM pii.inbox_senders$$, 'アプリ本体が送り主の記録を読む');
RESET ROLE;

-- ---------- 1つのキャンペーンに複数の出品（0069_ad_draft_listings） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
SELECT 'sp', 'auto', 'スキーマ 複数SKU', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, (SELECT id FROM core.users ORDER BY id LIMIT 1);
INSERT INTO core.ad_draft_listings (draft_id, listing_id, position)
SELECT d.id, l.id, row_number() OVER (ORDER BY l.id) - 1 FROM core.ad_campaign_drafts d, (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 2) l WHERE d.name = 'スキーマ 複数SKU';
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.ad_draft_listings x JOIN core.ad_campaign_drafts d ON d.id = x.draft_id WHERE d.name = 'スキーマ 複数SKU'), '下書きに出品を複数入れられる');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '4' WHERE name = 'スキーマ 複数SKU';
UPDATE core.ad_draft_listings SET ad_id = '41' WHERE position = 0 AND draft_id = (SELECT id FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数SKU');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_draft_listings WHERE draft_id = (SELECT id FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数SKU') AND position = 1$$, '作り始めた広告の出品を外す');
SELECT pg_temp.expect_error($$UPDATE core.ad_draft_listings SET ad_id = '42' WHERE position = 0 AND draft_id = (SELECT id FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数SKU')$$, '作れた広告の ID を変える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- Claude が考えた下書き（0070_ad_draft_ai_note） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, ai_note, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 50, '説明', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '呼び出しの記録なしに Claude の説明');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 広告の1日の上限（0071_ad_budget_cap） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_budget_cap (daily_cap, set_by) SELECT 3000, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が広告の上限を決める');
SET app.actor_kind = 'user';
INSERT INTO core.ad_budget_cap (daily_cap, set_by) SELECT 3000, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT daily_cap = 3000 FROM core.ad_budget_cap), '人が広告の上限を決められる');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_budget_cap$$, '広告の上限を消す');
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_cap SET daily_cap = 50$$, '広告の上限を100円未満にする');
SET app.actor_kind = 'ai';
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_cap SET daily_cap = 5000$$, 'AI が広告の上限を上げる');
RESET app.actor_kind;
RESET ROLE;
-- 消すのは、アプリ本体でなくても（トリガーで）止まる
SELECT pg_temp.expect_error($$DELETE FROM core.ad_budget_cap$$, '管理者でも広告の上限を消す');
-- テストのあと、上限はない状態に戻す（アプリのテストに残さない）
ALTER TABLE core.ad_budget_cap DISABLE TRIGGER ad_budget_cap_guard;
DELETE FROM core.ad_budget_cap;
ALTER TABLE core.ad_budget_cap ENABLE TRIGGER ad_budget_cap_guard;

-- ---------- 広告の自動運用（0072_ad_pacing） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget) VALUES ('99100', 'sp', 'スキーマ 自動運用', 'ENABLED', 1000) ON CONFLICT DO NOTHING;
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
  SELECT 'active', 17, 23, 50, 150, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が自動運用のルールを始める');
SET app.actor_kind = 'user';
INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
SELECT 'active', 17, 23, 50, 150, id FROM core.users ORDER BY id LIMIT 1;
INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) SELECT id, '99100' FROM core.ad_pacing_rules WHERE status = 'active';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_pacing_rules WHERE status = 'active'), '人が自動運用のルールを始められる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
  SELECT 'active', 18, 22, 50, 150, id FROM core.users ORDER BY id LIMIT 1$$, '動いている自動運用のルールを2つ');
SELECT pg_temp.expect_error($$UPDATE core.ad_pacing_rules SET max_pct = 300 WHERE status = 'active'$$, '動いている自動運用のルールの上げ幅を変える');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_rules (status, peak_start_hour, peak_end_hour, min_pct, max_pct, approved_by)
  SELECT 'stopped', 23, 17, 50, 150, id FROM core.users ORDER BY id LIMIT 1$$, '夜の時間帯の終わりが始まりより前');
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_pacing_campaigns (rule_id, campaign_id) SELECT id, '99100' FROM core.ad_pacing_rules LIMIT 1$$, '自動の処理が自動運用の対象を足す');
SELECT pg_temp.expect_error($$UPDATE core.ad_pacing_rules SET status = 'stopped', stopped_at = now(), stopped_by = approved_by$$, '自動の処理が自動運用を止める');
INSERT INTO core.ad_auto_changes (rule_id, campaign_id, hour_jst, usage_pct, multiplier_pct, targets_changed, reason, ok)
SELECT id, '99100', 18, 40, 140, 3, 'スキーマ テスト', true FROM core.ad_pacing_rules WHERE status = 'active';
SELECT pg_temp.expect_error($$UPDATE core.ad_auto_changes SET multiplier_pct = 200$$, '自動の変更の記録を書き換える');
INSERT INTO core.ad_budget_usage (campaign_id, captured_at, usage_pct, budget) VALUES ('99100', now(), 35.5, 1000);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_budget_usage WHERE campaign_id = '99100'), '予算の使い具合を残せる');
SET app.actor_kind = 'user';
UPDATE core.ad_pacing_rules SET status = 'stopped', stopped_at = now(), stopped_by = approved_by WHERE status = 'active';
SELECT pg_temp.expect_error($$UPDATE core.ad_pacing_rules SET status = 'active', stopped_at = NULL, stopped_by = NULL$$, '止めた自動運用のルールを動かす');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 出品詳細レポートの取り込み（0073_amazon_report_listings） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.amazon_report_listings (seller_sku, asin, item_name, fulfillment, status, price, quantity) VALUES ('SCHEMA-RPT-1', 'B0SCHEMA01', 'テスト商品', 'fba', 'Active', 129800, 3);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.amazon_report_listings WHERE seller_sku = 'SCHEMA-RPT-1'), '出品詳細レポートの行を残せる');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_listings (seller_sku, fulfillment) VALUES ('空白 あり', 'fba')$$, '形のちがうセラー SKU');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_listings (seller_sku, asin, fulfillment) VALUES ('SCHEMA-RPT-2', 'b0lower001', 'fba')$$, '形のちがう ASIN');
INSERT INTO core.amazon_report_requests (report_type, report_id, status) VALUES ('GET_MERCHANT_LISTINGS_ALL_DATA', '12345', 'pending');
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_requests (report_type, report_id, status) VALUES ('GET_MERCHANT_LISTINGS_ALL_DATA', '12346', 'done')$$, '終わった時刻のない済みのレポート');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 出品台帳（0074_listing_ledger） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_settings), '出品台帳の設定は1行ある');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_settings (id) VALUES (2)$$, '出品台帳の設定を2行にする');
SELECT pg_temp.expect_error($$UPDATE core.listing_settings SET round_unit = 1000, round_ending = 1000$$, '売価の末尾が丸めの単位以上');
INSERT INTO core.listing_categories (key, name, part_category, max_qty) VALUES ('schema-ram', 'メモリ', 'memory', 4);
SELECT pg_temp.expect_error($$INSERT INTO core.listing_categories (key, name, part_category) VALUES ('schema-x', 'なにか', 'keyboard')$$, '部品マスタにない種類');
INSERT INTO core.listing_parts (key, category_key, name, est_cost) VALUES ('schema-p1', 'schema-ram', 'DDR4 16GB', 6500);
SELECT pg_temp.expect_error($$INSERT INTO core.listing_parts (key, category_key, name, est_cost) VALUES ('schema-p2', 'schema-ram', 'DDR4 8GB', -1)$$, '見込みの仕入単価がマイナス');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_parts (key, category_key, name) VALUES ('schema-p1', 'schema-ram', '同じキー')$$, '出品用の部品のキーが重なる');
INSERT INTO core.listing_series (key, name, parent_sku) VALUES ('schema-s1', 'テストシリーズ', 'SCHEMA-PARENT');
INSERT INTO core.listing_axes (series_id, key, name, category_key) SELECT id, 'schema-a1', 'メモリ', 'schema-ram' FROM core.listing_series WHERE key = 'schema-s1';
SELECT pg_temp.expect_error($$INSERT INTO core.listing_axes (series_id, key, name, category_key) SELECT id, 'schema-a2', 'メモリ', 'schema-ram' FROM core.listing_series WHERE key = 'schema-s1'$$, '同じシリーズに同じ名前のバリエーション項目');
INSERT INTO core.listing_children (series_id, key, sku, price) SELECT id, 'schema-c1', 'SCHEMA-C1', 159800 FROM core.listing_series WHERE key = 'schema-s1';
INSERT INTO core.listing_child_parts (child_id, axis_id, listing_part_id, qty)
SELECT c.id, a.id, p.id, 2 FROM core.listing_children c, core.listing_axes a, core.listing_parts p WHERE c.key = 'schema-c1' AND a.key = 'schema-a1' AND p.key = 'schema-p1';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_child_parts cp JOIN core.listing_children c ON c.id = cp.child_id WHERE c.key = 'schema-c1'), '子の構成にバリエーション項目の値を入れられる');
SELECT pg_temp.expect_error($$UPDATE core.listing_children SET price = 0 WHERE key = 'schema-c1'$$, '売価が0円');
SELECT pg_temp.expect_error($$UPDATE core.listing_children SET sku = 'スキーマ' WHERE key = 'schema-c1'$$, '全角のセラー SKU');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_series_fixed (series_id, slot_key, listing_part_id) SELECT s.id, 'fan~5', p.id FROM core.listing_series s, core.listing_parts p WHERE s.key = 'schema-s1' AND p.key = 'schema-p1'$$, '固定の部品の枠の番号が4より大きい');
SELECT pg_temp.expect_error($$DELETE FROM core.listing_imports$$, '取り込みの記録を消す');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 出品用の部品と型番（0075_listing_part_models） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('memory', 'SCHEMA', 'SCH-MEM-16', 'テストメモリ 16GB', false) ON CONFLICT DO NOTHING;
INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('gpu', 'SCHEMA', 'SCH-GPU-1', 'テストGPU', true) ON CONFLICT DO NOTHING;
INSERT INTO core.listing_part_models (listing_part_id, part_model_id)
SELECT p.id, m.id FROM core.listing_parts p, core.part_models m WHERE p.key = 'schema-p1' AND m.model_no = 'SCH-MEM-16';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_part_models x JOIN core.listing_parts p ON p.id = x.listing_part_id WHERE p.key = 'schema-p1'), '出品用の部品に型番をひもづけられる');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_part_models (listing_part_id, part_model_id)
  SELECT p.id, m.id FROM core.listing_parts p, core.part_models m WHERE p.key = 'schema-p1' AND m.model_no = 'SCH-GPU-1'$$, '種類のちがう型番をひもづける');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 商品画像と素材（0076_listing_files） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.listing_files (name, purpose, storage_uri, content_type, bytes, sha256, kind, uploaded_by)
SELECT 'hero_SCHEMA-1_ab12.jpg', 'product', 'local:aa/' || repeat('a', 64) || '.jpg', 'image/jpeg', 1000, repeat('a', 64), 'hero', id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_files WHERE name = 'hero_SCHEMA-1_ab12.jpg'), '商品画像を記録できる');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_files (name, purpose, storage_uri, content_type, bytes, sha256, uploaded_by)
  SELECT '../etc/passwd.jpg', 'product', 'x', 'image/jpeg', 1, repeat('a', 64), id FROM core.users LIMIT 1$$, '画像の名前にパスの記号');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_files (name, purpose, storage_uri, content_type, bytes, sha256, uploaded_by)
  SELECT 'x.pdf', 'product', 'x', 'application/pdf', 1, repeat('a', 64), id FROM core.users LIMIT 1$$, '画像でないファイル');
SELECT pg_temp.expect_error($$DELETE FROM core.listing_files$$, '商品画像の記録を消す');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 在庫ファイルと書き出しの記録（0077_listing_exports） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.listing_templates (file_name, storage_uri, sha256, fp, info, uploaded_by)
SELECT 'schema.xlsx', 'local:aa/' || repeat('b', 64) || '.xlsx', repeat('b', 64), 'f1-10', '{"columns": []}', id FROM core.users ORDER BY id LIMIT 1;
INSERT INTO core.listing_exports (exported_by, template_id, preset, file_name, storage_uri, row_count, priced, rows)
SELECT u.id, t.id, 'new', 'amazon_new.xlsx', 'x', 1, 1, '[["SCHEMA-1", "create", 159800]]' FROM core.users u, core.listing_templates t WHERE t.file_name = 'schema.xlsx' ORDER BY u.id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_exports WHERE file_name = 'amazon_new.xlsx'), '書き出しを記録できる');
SELECT pg_temp.expect_error($$UPDATE core.listing_exports SET rows = '[]' WHERE file_name = 'amazon_new.xlsx'$$, '書き出した行の記録を書き換える');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_exports (exported_by, template_id, preset, file_name, storage_uri, row_count, priced, rows)
  SELECT u.id, t.id, 'everything', 'x.xlsx', 'x', 0, 0, '[]' FROM core.users u, core.listing_templates t LIMIT 1$$, '決まっていない書き出しの種類');
UPDATE core.listing_exports SET undone_at = now() WHERE file_name = 'amazon_new.xlsx';
SELECT pg_temp.check((SELECT undone_at IS NOT NULL FROM core.listing_exports WHERE file_name = 'amazon_new.xlsx'), '登録の取り消しを記録できる');
RESET app.actor_kind;
RESET ROLE;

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

-- ---------- SP の商品ターゲティングの下書き（0079_ad_drafts_sp_product） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sp_targets, created_by)
SELECT 'sp', 'product', 'スキーマ SP商品', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40,
  '[{"type":"asin","id":"B0ZZSCHEMA","matchType":"PRODUCT_EXACT","source":"manual","bid":null}]', (SELECT id FROM core.users ORDER BY id LIMIT 1);
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_campaign_drafts WHERE name = 'スキーマ SP商品'), 'SP 商品ターゲティングの下書きを作れる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, created_by)
  SELECT 'sp', 'product', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  '狙う先のない SP 商品ターゲティング');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, sp_targets, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"type":"category","id":"1"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'オートに商品ターゲティングの狙う先');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, tactic, sd_targets, sp_targets, created_by)
  SELECT 'sd', 'product', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, 'T00020', '[{"kind":"similar_product"}]', '[{"type":"category","id":"1"}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'SD に SP の商品ターゲティング');
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '2' WHERE name = 'スキーマ SP商品';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET sp_targets = '[{"type":"category","id":"9"}]' WHERE name = 'スキーマ SP商品'$$, '作り始めた SP 商品ターゲティングの狙う先を変える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 代表の広告の変更（0080_ad_manual_changes） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget) VALUES ('8080808080', 'sp', 'スキーマ 代表の変更', 'ENABLED', 1000) ON CONFLICT DO NOTHING;
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, new_name, reason, origin, status, decided_by, decided_at, applied_at)
SELECT 'rename', 'sp', '8080808080', '新しい名前', '代表が画面で名前を変えた', 'manual', 'applied', id, now(), now() FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_change_proposals WHERE campaign_id = '8080808080' AND kind = 'rename'), '代表の名前の変更を残せる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason, origin, status) VALUES ('archive', 'sp', '8080808080', 'x', 'manual', 'proposed')$$, '代表の変更を案のままにする');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason) VALUES ('archive', 'sp', '8080808080', 'x')$$, 'プログラムが削除の案を作る');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason, origin, status, decided_by, decided_at, applied_at)
  SELECT 'rename', 'sp', '8080808080', 'x', 'manual', 'applied', id, now(), now() FROM core.users ORDER BY id LIMIT 1$$, '新しい名前のない名前の変更');
INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, reason, origin, status, decided_by, decided_at, error)
SELECT 'archive', 'sp', '8080808080', '代表が画面で削除した', 'manual', 'failed', id, now(), 'テスト' FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.expect_error($$UPDATE core.ad_change_proposals SET status = 'applied', applied_at = now() WHERE campaign_id = '8080808080' AND kind = 'archive'$$, '代表の変更の記録を書き換える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 広告の実績を日ごとの行で残す（0081_ad_daily_stats） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.ad_report_requests (report_id, start_date, end_date, ad_product, report_kind) VALUES ('rep-schema-daily-01', '2026-12-01', '2026-12-14', 'sp', 'purchased_product');
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_report_requests WHERE report_id = 'rep-schema-daily-01'), '日ごとのレポートの種類を頼める');
INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
VALUES ('2026-12-10', 'sp', '99000002', 'close-match', 'ゲーミングpc 白', 10, 1, 60, 0, 0, 0);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_search_term_daily (metric_date, ad_product, campaign_id, target_text, search_term, impressions, clicks, cost, sales, orders, units)
  VALUES ('2026-12-10', 'sd', '99000002', 'x', 'y', 0, 0, 0, 0, 0, 0)$$, 'SD の検索語句（日ごと）');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_target_daily (metric_date, ad_product, campaign_id, target_text, impressions, clicks, cost, sales, orders, units)
  VALUES ('2026-12-10', 'sp', '99000002', 'x', 0, 0, -1, 0, 0, 0)$$, '日ごとの広告費がマイナス');
INSERT INTO core.ad_product_daily (metric_date, campaign_id, asin, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders)
VALUES ('2026-12-10', '99000002', 'B0SCHEMA01', 100, 2, 160, 0, 0, 0, 0, 0);
SELECT pg_temp.expect_error($$INSERT INTO core.ad_product_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units, same_sku_sales, same_sku_orders)
  VALUES ('2026-12-10', '99000002', 0, 0, 0, 0, 0, 0, 0, 0)$$, 'ASIN も SKU もない広告した商品');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_purchased_daily (metric_date, campaign_id, purchased_asin, orders, units, sales)
  VALUES ('2026-12-10', '99000002', 'あいうえお', 1, 1, 100)$$, '買われた ASIN の形がおかしい');
SELECT pg_temp.expect_error($$UPDATE core.ad_product_daily SET cost = 0 WHERE campaign_id = '99000002'$$, '日ごとの実績を書き換える（入れ替えは消して入れ直す）');
DELETE FROM core.ad_search_term_daily WHERE campaign_id = '99000002';
DELETE FROM core.ad_product_daily WHERE campaign_id = '99000002';
RESET app.actor_kind;
RESET ROLE;

-- ---------- 広告の方針表と週1回の診断（0082_ad_policy_diagnosis） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_series_policies (series_key, ratio_pct, updated_by) SELECT 'sku:1', 80, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が方針表を書く');
SET app.actor_kind = 'user';
INSERT INTO core.ad_series_policies (series_key, tacos_target_pct, ratio_pct, updated_by) SELECT 'sku:9001', 5.5, 80, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.ad_series_policies WHERE series_key = 'sku:9001'), '人は方針表を書ける');
SELECT pg_temp.expect_error($$UPDATE core.ad_series_policies SET ratio_pct = 120 WHERE series_key = 'sku:9001'$$, '決めた割合が100%を超える');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_series_policies (series_key, updated_by) SELECT 'abc', id FROM core.users ORDER BY id LIMIT 1$$, 'シリーズのキーの形がおかしい');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_series_policies WHERE series_key = 'sku:9001'$$, '方針表を消す');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sku_roles (sku_id, role, updated_by) SELECT (SELECT id FROM core.skus ORDER BY id LIMIT 1), 'boss', id FROM core.users ORDER BY id LIMIT 1$$, '決まっていない役割');
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.amazon_report_requests (report_type, report_id, status) VALUES ('GET_SALES_AND_TRAFFIC_REPORT', 'r1', 'pending')$$, 'ビジネスレポートに日付がない');
INSERT INTO core.asin_traffic_daily (metric_date, asin, sessions, page_views, units, sales) VALUES ('2026-12-01', 'B0SCHEMA01', 10, 12, 1, 1000);
SELECT pg_temp.expect_error($$INSERT INTO core.asin_traffic_daily (metric_date, asin, sessions, page_views, units, sales) VALUES ('2026-12-02', 'B0SCHEMA01', -1, 0, 0, 0)$$, 'セッションがマイナス');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_diagnoses (week_start, series_key, series_name, metrics, ad_fixes) VALUES ('2026-12-21', 'sku:1', 'x', '{}', '["1","2","3","4"]')$$, '直すことが4つ以上');
DELETE FROM core.asin_traffic_daily WHERE asin = 'B0SCHEMA01';
RESET app.actor_kind;
RESET ROLE;

-- ---------- 検索語句の関連性の仕分け（0083_ad_term_relevance） ----------
SET ROLE zb_app;
SET app.actor_kind = 'ai';
INSERT INTO core.ad_term_relevance (series_key, term_norm, verdict, reason) VALUES ('sku:9001', 'ps5 コントローラー', 'unrelated', 'ゲーム機の周辺機器');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_term_relevance (series_key, term_norm, verdict) VALUES ('sku:9001', 'ps5 コントローラー', 'related')$$, '同じシリーズの同じ語句を二度仕分ける');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_term_relevance (series_key, term_norm, verdict) VALUES ('sku:9001', 'x', 'maybe')$$, '決まっていない仕分け');
SELECT pg_temp.expect_error($$UPDATE core.ad_term_relevance SET verdict = 'related' WHERE series_key = 'sku:9001'$$, '仕分けを書き換える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 1つのキャンペーンに広告グループを複数（0084_ad_draft_groups） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, extra_groups, created_by)
  SELECT 'sp', 'auto', 'x', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"key":"g1","name":"x","listingIds":[],"keywords":[]}]', (SELECT id FROM core.users ORDER BY id LIMIT 1)$$,
  'オートに追加の広告グループ');
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, extra_groups, created_by)
  SELECT 'sp', 'manual', 'スキーマ 複数グループ', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 40, '[{"keyword":"x","matchType":"EXACT","bid":null}]', '[{"key":"g1","name":"x","listingIds":[],"keywords":[]}]', (SELECT id FROM core.users ORDER BY id LIMIT 1);
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = created_by, decided_at = now(), campaign_id = '3' WHERE name = 'スキーマ 複数グループ';
UPDATE core.ad_campaign_drafts SET extra_done = '{"g1":{"adGroupId":"4"}}' WHERE name = 'スキーマ 複数グループ';
SELECT pg_temp.check((SELECT extra_done ? 'g1' FROM core.ad_campaign_drafts WHERE name = 'スキーマ 複数グループ'), '作り始めても、作れたところまでは残せる');
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET extra_groups = '[]' WHERE name = 'スキーマ 複数グループ'$$, '作り始めた下書きの追加の広告グループを変える');
RESET app.actor_kind;
RESET ROLE;

-- ---------- セール（0085_ad_sales） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, created_by) SELECT 'x', '{1}', now(), now() + interval '1 day', 130, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理がセールを登録する');
SET app.actor_kind = 'user';
INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, budget_add, created_by) SELECT 'スキーマ セール', '{1}', now() + interval '1 day', now() + interval '3 days', 130, 500, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, created_by) SELECT 'x', '{1}', now(), now() + interval '40 days', 130, id FROM core.users ORDER BY id LIMIT 1$$, 'セールの期間が31日を超える');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_sales (name, campaign_ids, starts_at, ends_at, bid_pct, created_by) SELECT 'x', '{1}', now(), now() + interval '1 day', 250, id FROM core.users ORDER BY id LIMIT 1$$, '入札の倍率が200%を超える');
SELECT pg_temp.expect_error($$UPDATE core.ad_sales SET bid_pct = 150 WHERE name = 'スキーマ セール'$$, 'セールの中身を変える');
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$UPDATE core.ad_sales SET status = 'approved', approved_at = now(), approved_by = created_by WHERE name = 'スキーマ セール'$$, '自動の処理がセールを承認する');
SET app.actor_kind = 'user';
UPDATE core.ad_sales SET status = 'approved', approved_at = now(), approved_by = created_by WHERE name = 'スキーマ セール';
SET app.actor_kind = 'system';
UPDATE core.ad_sales SET status = 'active', started_at = now() WHERE name = 'スキーマ セール';
SELECT pg_temp.check((SELECT status = 'active' FROM core.ad_sales WHERE name = 'スキーマ セール'), 'システムはセールの始まりを記録できる');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_sales WHERE name = 'スキーマ セール'$$, 'セールを消す');
RESET app.actor_kind;
RESET ROLE;

-- ---------- 広告の1日の上限の内訳：PC・小物（0086_ad_budget_subcaps） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) SELECT 'pc', 3000, id FROM core.users ORDER BY id LIMIT 1$$, '自動の処理が PC の上限を決める');
SET app.actor_kind = 'user';
INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) SELECT 'parts', 1000, id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT daily_cap = 1000 FROM core.ad_budget_subcaps WHERE grp = 'parts'), '人が小物の上限を決められる');
SELECT pg_temp.expect_error($$INSERT INTO core.ad_budget_subcaps (grp, daily_cap, set_by) SELECT 'other', 1000, id FROM core.users ORDER BY id LIMIT 1$$, 'PC・小物以外のまとまりを作る');
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_subcaps SET daily_cap = 50$$, '内訳の上限を100円未満にする');
SELECT pg_temp.expect_error($$DELETE FROM core.ad_budget_subcaps$$, '内訳の上限を消す');
SET app.actor_kind = 'ai';
SELECT pg_temp.expect_error($$UPDATE core.ad_budget_subcaps SET daily_cap = 5000$$, 'AI が内訳の上限を上げる');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) > 0 FROM audit.log WHERE table_name = 'core.ad_budget_subcaps'), '内訳の上限の変更が監査ログに残る');
ALTER TABLE core.ad_budget_subcaps DISABLE TRIGGER ad_budget_subcaps_guard;
DELETE FROM core.ad_budget_subcaps;
ALTER TABLE core.ad_budget_subcaps ENABLE TRIGGER ad_budget_subcaps_guard;

-- ---------- スマホへの知らせ（0087_push_subscriptions） ----------
SET ROLE zb_app;
SET app.actor_kind = 'user';
INSERT INTO core.push_subscriptions (user_id, endpoint, p256dh, auth, label) SELECT id, 'https://push.example.test/schema', repeat('B', 87), repeat('a', 22), 'スキーマ' FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.expect_error($$INSERT INTO core.push_subscriptions (user_id, endpoint, p256dh, auth) SELECT id, 'http://push.example.test/x', repeat('B', 87), repeat('a', 22) FROM core.users ORDER BY id LIMIT 1$$, 'https でない宛先を登録する');
SELECT pg_temp.expect_error($$INSERT INTO core.push_subscriptions (user_id, endpoint, p256dh, auth) SELECT id, 'https://push.example.test/y', 'x', repeat('a', 22) FROM core.users ORDER BY id LIMIT 1$$, '形のちがう鍵を登録する');
DELETE FROM core.push_subscriptions WHERE endpoint = 'https://push.example.test/schema';
SELECT pg_temp.expect_error($$DELETE FROM core.push_deliveries$$, 'アプリが知らせの記録を消す');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT count(*) = 2 FROM audit.log WHERE table_name = 'core.push_subscriptions' AND (coalesce(after, before) ->> 'label') = 'スキーマ'), '端末の登録・削除が監査ログに残る');
SELECT pg_temp.check((SELECT bool_and(coalesce(after, before) ?| ARRAY['endpoint', 'p256dh', 'auth'] = false) FROM audit.log WHERE table_name = 'core.push_subscriptions'), '監査ログに宛先と鍵の値を残さない');

-- ---------- セール専用のキャンペーンの終わる日時（0088_ad_draft_ends_at） ----------
SELECT pg_temp.check((SELECT count(*) = 1 FROM pg_constraint WHERE conname = 'ad_campaign_drafts_ends_sp'), '終わる日時は SP の下書きだけ（制約がある）');
SET ROLE zb_app;
SET app.actor_kind = 'user';
INSERT INTO core.ad_campaign_drafts (ad_product, targeting, name, listing_id, daily_budget, default_bid, keywords, created_by, ends_at)
  SELECT 'sp', 'auto', 'スキーマ セール専用', (SELECT id FROM core.amazon_listings ORDER BY id LIMIT 1), 1000, 30, '[]', u.id, now() + interval '3 days' FROM core.users u ORDER BY u.id LIMIT 1;
UPDATE core.ad_campaign_drafts SET status = 'failed', decided_by = (SELECT id FROM core.users ORDER BY id LIMIT 1), decided_at = now() WHERE name = 'スキーマ セール専用';
SELECT pg_temp.expect_error($$UPDATE core.ad_campaign_drafts SET ends_at = now() + interval '9 days' WHERE name = 'スキーマ セール専用'$$, '作り始めた下書きの終わる日時を変える');
UPDATE core.ad_campaign_drafts SET status = 'discarded' WHERE name = 'スキーマ セール専用';
RESET app.actor_kind;
RESET ROLE;

-- ---------- 出品台帳をアプリで直した時刻（0089_listing_app_edit） ----------
SET ROLE zb_app;
SET app.actor_kind = 'user';
UPDATE core.listing_settings SET app_edited_at = now() WHERE id = 1;
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT app_edited_at IS NOT NULL FROM core.listing_settings WHERE id = 1), 'アプリが台帳を直した時刻を残せる');

-- ---------- 後仕入れの自動化（0090_purchase_auto） ----------
SELECT pg_temp.check((SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema = 'core' AND table_name = 'purchase_drafts' AND column_name IN ('supplier_name', 'line_hints', 'auto_note')), '下書きに仕入先の名前・明細の見立て・自動で確定した理由がある');
SELECT pg_temp.check((SELECT count(*) = 2 FROM information_schema.columns WHERE table_schema = 'core' AND column_name = 'auto_created' AND table_name IN ('suppliers', 'part_models')), '自動で作った仕入先・部品に印がある');
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$UPDATE core.purchase_drafts SET line_hints = '{}'::jsonb WHERE false OR id = (SELECT min(id) FROM core.purchase_drafts)$$, '明細の見立てを配列でない形で入れる');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT pg_get_constraintdef(oid) LIKE '%classify_purchase_lines%' FROM pg_constraint WHERE conname = 'ai_jobs_kind_check'), 'AI の仕事に「仕入れの明細の仕分け」がある');

-- ---------- 仕入れの値引き・ポイントの行（0091_purchase_minus_lines） ----------
SELECT pg_temp.check(
  (SELECT array_agg(core.share_of(1000, 3, k) ORDER BY k) = '{334,333,333}' AND (SELECT array_agg(core.share_of(-1000, 3, j) ORDER BY j) FROM generate_series(1, 3) j) = '{-334,-333,-333}'
     FROM generate_series(1, 3) k), '1個ずつに分けた額は、マイナスでも合計がぴったり合う');
SET ROLE zb_app;
-- 登録したあとの金額の変更は 0092 が守るので、ここは登録と同じトランザクションの中で確かめる
BEGIN;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method)
VALUES (1, 'SO-MINUS', '2026-12-10', 32000, 2909, 'card');
CREATE TEMP VIEW mn AS SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-MINUS';
CREATE TEMP VIEW mnl AS SELECT l.id FROM core.purchase_lines l JOIN mn ON mn.id = l.purchase_id WHERE l.part_model_id IS NOT NULL;
-- 部品 3個（税抜 10,000円）に、値引き 1,100円（税抜 1,000円）
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, alloc_excl_tax, extra_kind)
SELECT id, 3, 'ケースファン', 3, 11000, 1000, -1000, NULL FROM mn
UNION ALL SELECT id, NULL, '値引き', 1, -1100, -100, 0, 'discount' FROM mn;
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, id, 10000, 1000 FROM mnl;
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, id, 10000, 1000 FROM mnl;
SELECT pg_temp.check((SELECT array_agg(alloc_cost ORDER BY id) = '{-334,-333}' FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl)),
  '入荷のとき、値引きを1個ずつに分けて引く');
-- 入荷したあとにポイントの行を足す（税抜 200円）→ 入荷済みの部品にも当て直す
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, NULL, 'ポイント', 1, -220, -20, 'points' FROM mn;
UPDATE core.purchase_lines SET alloc_excl_tax = -1200 WHERE id = (SELECT id FROM mnl);
INSERT INTO core.part_items (part_model_id, purchase_line_id, cost_excl_tax, cost_tax) SELECT 3, id, 10000, 1000 FROM mnl;
SELECT pg_temp.check((SELECT sum(alloc_cost) = -1200 AND count(*) = 3 FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl)),
  '入荷したあとに足したポイントも、入荷済みの部品に当て直し、全部入荷すると合計が合う');
SELECT pg_temp.check((SELECT count(*) = 2 AND count(DISTINCT extra_kind) = 2 FROM core.purchase_lines WHERE purchase_id = (SELECT id FROM mn) AND unit_price < 0),
  '値引きとポイントは、別の種類として残る');
-- 届かない分を閉じると、届く数で分け直す
DELETE FROM core.part_items WHERE id = (SELECT max(id) FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl));
UPDATE core.purchase_lines SET closed_qty = 1, closed_reason = 'shortage', closed_at = now() WHERE id = (SELECT id FROM mnl);
SELECT pg_temp.check((SELECT array_agg(alloc_cost ORDER BY id) = '{-600,-600}' FROM core.part_items WHERE purchase_line_id = (SELECT id FROM mnl)),
  '届かない分を閉じたら、値引きも届く数で分け直す');
SELECT pg_temp.expect_error($$UPDATE core.purchase_lines SET alloc_excl_tax = -20001 WHERE id = (SELECT id FROM mnl)$$, '部品の額より大きい値引き（原価がマイナス）');
SELECT pg_temp.expect_error($$UPDATE core.purchase_lines SET unit_price = -1 WHERE id = (SELECT id FROM mnl)$$, '部品の単価をマイナスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax) SELECT id, NULL, '送料', 1, -500, -45 FROM mn$$, '種類のない行をマイナスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, NULL, '送料', 1, -500, -45, 'shipping' FROM mn$$, '送料をマイナスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, NULL, '値引き', 1, 500, 45, 'discount' FROM mn$$, '値引きをプラスにする');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, 3, 'ファン', 1, 500, 45, 'shipping' FROM mn$$, '部品の行に部品以外の種類を付ける');
DROP VIEW mnl; DROP VIEW mn;
COMMIT;
RESET ROLE;

-- ---------- 仕入れの金額を直した記録と守り（0092_purchase_corrections） ----------
SET ROLE zb_app;
INSERT INTO core.purchases (supplier_id, supplier_order_no, ordered_on, total_amount, tax_amount, payment_method) VALUES (1, 'SO-FIX', '2026-12-10', 11000, 1000, 'card');
INSERT INTO core.purchase_lines (purchase_id, part_model_id, description, qty, unit_price, unit_tax) SELECT id, 3, 'ケースファン', 1, 11000, 1000 FROM core.purchases WHERE supplier_order_no = 'SO-FIX';
CREATE TEMP VIEW fx AS SELECT id FROM core.purchases WHERE supplier_order_no = 'SO-FIX';
SET app.actor_user_id = '1';
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) SELECT id, 'fix', '自動', '{}', '{}', 1 FROM fx$$, '自動の処理が直した記録を作る');
SELECT pg_temp.expect_error($$UPDATE core.purchases SET total_amount = 10000 WHERE id = (SELECT id FROM fx)$$, '自動の処理が仕入れの合計を変える');
SET app.actor_kind = 'ai';
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) SELECT id, 'fix', 'AI', '{}', '{}', 1 FROM fx$$, 'AI が直した記録を作る');
SELECT pg_temp.expect_error($$UPDATE core.purchases SET tax_amount = 0 WHERE id = (SELECT id FROM fx)$$, 'AI が仕入れの消費税を変える');
SELECT pg_temp.expect_error($$UPDATE core.purchase_lines SET unit_price = 1 WHERE purchase_id = (SELECT id FROM fx)$$, 'AI が明細の単価を変える');
SELECT pg_temp.expect_error($$DELETE FROM core.purchase_lines WHERE purchase_id = (SELECT id FROM fx)$$, 'AI が明細を消す');
SET app.actor_kind = 'user';
SELECT pg_temp.expect_error($$UPDATE core.purchases SET total_amount = 10000 WHERE id = (SELECT id FROM fx)$$, '記録を残さずに合計を変える');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_lines (purchase_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, '値引き', 1, -100, -9, 'discount' FROM fx$$, '記録を残さずに値引きの行を足す');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) SELECT id, 'fix', '別の人', '{}', '{}', 2 FROM fx$$, 'ほかの人の名前で記録する');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) SELECT id, 'fix', '  ', '{}', '{}', 1 FROM fx$$, '理由なしで直す');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) SELECT id, 'keep', 'x', '{"total": 1}', '{"total": 2}', 1 FROM fx$$, '「このままでよい」で値を変える');
SELECT pg_temp.expect_error($$INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) SELECT id, 'fix', 'x', '{}', '{}', 1 FROM core.purchases WHERE supplier_order_no = 'IMP-1'$$, '輸入の買い付けをここで直す');
BEGIN;
INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by, txid) SELECT id, 'fix', '値引きの読み落とし', '{"total": 11000}', '{"total": 9900}', 1, 0 FROM fx;
INSERT INTO core.purchase_lines (purchase_id, description, qty, unit_price, unit_tax, extra_kind) SELECT id, '値引き', 1, -1100, -100, 'discount' FROM fx;
UPDATE core.purchase_lines SET alloc_excl_tax = -1000 WHERE purchase_id = (SELECT id FROM fx) AND part_model_id IS NOT NULL;
UPDATE core.purchases SET total_amount = 9900, tax_amount = 900 WHERE id = (SELECT id FROM fx);
COMMIT;
SELECT pg_temp.check((SELECT total_amount = 9900 FROM core.purchases WHERE id = (SELECT id FROM fx)), '人が記録を残せば直せる');
SELECT pg_temp.expect_error($$UPDATE core.purchases SET total_amount = 1 WHERE id = (SELECT id FROM fx)$$, '前に直した記録を使って、もう一度変える');
SELECT pg_temp.expect_error($$UPDATE core.purchase_corrections SET reason = '書き換え' WHERE purchase_id = (SELECT id FROM fx)$$, '直した記録を書き換える');
SELECT pg_temp.expect_error($$DELETE FROM core.purchase_corrections WHERE purchase_id = (SELECT id FROM fx)$$, '直した記録を消す');
SELECT pg_temp.expect_error($$INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by) SELECT 'purchase', id, 9000001, 'sending', '2026-12-10', 11000, false, '{}', 1 FROM fx$$, '直す前の額で freee に送る');
INSERT INTO core.freee_deals (source_type, source_id, company_id, status, issue_date, amount, settled, payload, created_by) SELECT 'purchase', id, 9000001, 'sending', '2026-12-10', 9900, false, '{}', 1 FROM fx;
SELECT pg_temp.expect_error($q$DO $do$ BEGIN
  INSERT INTO core.purchase_corrections (purchase_id, kind, reason, before, after, created_by) SELECT id, 'fix', 'x', '{}', '{}', 1 FROM fx;
  UPDATE core.purchases SET total_amount = 11000 WHERE id = (SELECT id FROM fx);
END $do$$q$, 'freee に送っている途中の仕入れを直す');
DROP VIEW fx;
RESET app.actor_kind;
RESET app.actor_user_id;
RESET ROLE;

\echo ALL TESTS PASSED
