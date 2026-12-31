-- =====================================================================
-- 注文の進み具合のページからのお問い合わせ（仕様書 F16・F2）
--   ・受信箱では、製品のページ（QR）と同じ窓口（channel = 'page'）に入れる。個体がまだ決まらない注文なので、unit_id の代わりに order_id を持つ
--   ・本人確認の確認コードは、注文に登録されたアドレスにだけ送る。回数の制限は注文ごとに数える
-- =====================================================================
BEGIN;

ALTER TABLE core.conversations DROP CONSTRAINT conversations_page_owner;
ALTER TABLE core.conversations ADD CONSTRAINT conversations_page_owner
  CHECK (channel <> 'page' OR (customer_id IS NOT NULL AND (unit_id IS NOT NULL OR order_id IS NOT NULL)));
CREATE UNIQUE INDEX conversations_order_page_uq ON core.conversations (order_id, customer_id) WHERE channel = 'page' AND unit_id IS NULL;

ALTER TABLE pii.customer_codes ALTER COLUMN unit_id DROP NOT NULL;
ALTER TABLE pii.customer_codes ADD COLUMN order_id bigint REFERENCES core.orders(id);
ALTER TABLE pii.customer_codes ADD CONSTRAINT customer_codes_from CHECK ((unit_id IS NULL) <> (order_id IS NULL));
CREATE INDEX ON pii.customer_codes (order_id, created_at DESC) WHERE order_id IS NOT NULL;

COMMIT;
