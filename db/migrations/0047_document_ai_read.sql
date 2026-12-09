-- =====================================================================
-- 書類の読み取り（ローカルLLM）
--   ・事務所のローカルLLMが、書類の日付・取引先・金額・インボイス登録番号・種類を読む
--   ・空いている項目だけに入れる（人が入れた値は書き換えない）。どの項目を AI が入れたかを残し、画面で示す
--   ・確定（確認済み）は人がする。確定するまで要確認のまま
-- =====================================================================

BEGIN;

ALTER TABLE core.documents
  ADD COLUMN ai_read_at timestamptz,
  ADD COLUMN ai_fields  text[] NOT NULL DEFAULT '{}'
    CHECK (ai_fields <@ ARRAY['kind', 'issued_on', 'counterparty', 'amount', 'invoice_reg_no']::text[]);

COMMIT;
