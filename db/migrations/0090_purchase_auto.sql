-- =====================================================================
-- 後仕入れの自動化（注文・発送のメール → 仕入れの自動登録 → 届いたらバーコードで紐づけ）
--   ・どのショップのメールでも AI（事務所の LLM、だめなら伏せ字にして Claude）が読む：gmail_messages.shop を決まったショップ以外も入れられるように
--   ・下書きは、読めたら自動で確定する（代表の決定）。新しい仕入先・新しい部品も自動で登録し、自動で作ったものに印を付ける
--   ・明細ごとの「PC の部品か・種類・メーカー・型番」の見立て（line_hints）と、自動で確定したときの理由（auto_note）を残す
--   ・部品のない注文（工具・梱包材など）は仕入れにせず、経費（支払いの明細の経費の区分）に回す
-- =====================================================================
BEGIN;

ALTER TABLE core.gmail_messages DROP CONSTRAINT IF EXISTS gmail_messages_shop_check;
ALTER TABLE core.gmail_messages ADD CONSTRAINT gmail_messages_shop_check CHECK (shop IS NULL OR length(btrim(shop)) BETWEEN 1 AND 100);

ALTER TABLE core.purchase_drafts
  ADD COLUMN supplier_name text CHECK (supplier_name IS NULL OR length(btrim(supplier_name)) BETWEEN 1 AND 100),
  ADD COLUMN line_hints jsonb CHECK (line_hints IS NULL OR jsonb_typeof(line_hints) = 'array'),
  ADD COLUMN auto_note text CHECK (auto_note IS NULL OR length(auto_note) <= 500);

ALTER TABLE core.suppliers ADD COLUMN auto_created boolean NOT NULL DEFAULT false;
ALTER TABLE core.part_models ADD COLUMN auto_created boolean NOT NULL DEFAULT false;

ALTER TABLE core.ai_jobs DROP CONSTRAINT ai_jobs_kind_check;
ALTER TABLE core.ai_jobs ADD CONSTRAINT ai_jobs_kind_check
  CHECK (kind IN ('ping', 'read_document', 'read_order_mail', 'read_receipt', 'draft_reply', 'classify_mail', 'classify_purchase_lines'));

COMMIT;
