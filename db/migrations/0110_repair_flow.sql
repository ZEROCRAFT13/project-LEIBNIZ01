-- =====================================================================
-- 修理の受付から返送まで（仕様書 F3・F4）
--   ・状態を進めるのは、人かお客様の操作だけ
--   ・有償の修理は、お客様の同意と入金の確認がそろうまで始められない
--   ・お客様の書いた文は pii（製品ページの会話）に置く。ここの symptom は、症状の分類か、個人情報を含まない社内の控え
-- =====================================================================
BEGIN;

ALTER TABLE core.repair_tickets DROP CONSTRAINT repair_tickets_status_check;
ALTER TABLE core.repair_tickets ADD CONSTRAINT repair_tickets_status_check CHECK (status IN
  ('received', 'awaiting_arrival', 'diagnosing', 'awaiting_reply', 'waiting_parts', 'repairing', 'inspecting', 'returned', 'cancelled'));
-- 無償か有償かは、受付を認めるときに決める
ALTER TABLE core.repair_tickets ALTER COLUMN coverage DROP NOT NULL;
ALTER TABLE core.repair_tickets DROP CONSTRAINT repair_tickets_check;

ALTER TABLE core.repair_tickets
  ADD COLUMN customer_id          bigint REFERENCES core.customers(id), -- ページで見られるお客様（いなければ、社内だけ）
  ADD COLUMN requested_on_page    boolean NOT NULL DEFAULT false,
  ADD COLUMN status_changed_at    timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN instructions         text,        -- 送り先・梱包など、お客様への案内
  ADD COLUMN arrived_at           timestamptz,
  ADD COLUMN unit_status_before   text,        -- 届く前の個体の状態。返送したら戻す
  ADD COLUMN estimate_detail      text,        -- 見積の内容と振込先（お客様に見せる）
  ADD COLUMN estimate_declined_at timestamptz,
  ADD COLUMN reply_note           text,        -- ページ以外で返事をもらったとき、人が何で確かめたか
  ADD COLUMN payment_confirmed_at timestamptz,
  ADD COLUMN repaired_by          bigint REFERENCES core.users(id),
  ADD COLUMN inspected_by         bigint REFERENCES core.users(id),
  ADD COLUMN result_note          text,        -- 直した内容（お客様に見せる）
  ADD COLUMN carrier              text,
  ADD COLUMN tracking_no          text;

UPDATE core.repair_tickets SET status_changed_at = coalesce(returned_at, received_at);

ALTER TABLE core.repair_tickets
  ADD CONSTRAINT repair_coverage_decided CHECK (coverage IS NOT NULL OR status IN ('received', 'cancelled')),
  ADD CONSTRAINT repair_paid_needs_estimate CHECK (coverage IS DISTINCT FROM 'paid' OR estimate_amount IS NOT NULL OR status IN ('received', 'awaiting_arrival', 'diagnosing', 'cancelled')),
  ADD CONSTRAINT repair_paid_needs_payment CHECK (coverage IS DISTINCT FROM 'paid' OR status NOT IN ('repairing', 'waiting_parts') OR (estimate_approved_at IS NOT NULL AND payment_confirmed_at IS NOT NULL)),
  ADD CONSTRAINT repair_one_answer CHECK (estimate_approved_at IS NULL OR estimate_declined_at IS NULL),
  ADD CONSTRAINT repair_inspector_differs CHECK (inspected_by <> repaired_by); -- 検品は、修理した人と別の人

-- 進んでいる修理は、1台に1件
CREATE UNIQUE INDEX repair_tickets_open_uq ON core.repair_tickets (unit_id) WHERE status NOT IN ('returned', 'cancelled');
CREATE INDEX ON core.repair_tickets (customer_id);

COMMIT;
