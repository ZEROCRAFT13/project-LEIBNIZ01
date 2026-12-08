-- =====================================================================
-- 発送・配達のメールで、仕入れの「モノ」の状態を進める（仕様書 F3）
--   ・ショップの「発送のお知らせ」から、注文番号・運送会社・追跡番号を読み、その仕入れに発送を登録する（輸送中）
--   ・Amazon の「配達済み」から注文番号を読み、その仕入れを到着済みにする
--   ・メールが来たときに、まだ仕入れが確定していない（下書きのまま）ことがあるので、
--     読んだ知らせをいったんここに置き、仕入れができたら反映する（waiting → applied）
--   ・残すのは注文番号・運送会社・追跡番号だけ（本文・宛名・住所は残さない）
-- =====================================================================

BEGIN;

-- Gmail の読み取り結果に「発送・配達の知らせ」を足す
ALTER TABLE core.gmail_messages DROP CONSTRAINT gmail_messages_result_check;
ALTER TABLE core.gmail_messages ADD CONSTRAINT gmail_messages_result_check
  CHECK (result IN ('draft', 'not_order', 'duplicate', 'error', 'shipping'));

CREATE TABLE core.purchase_mail_events (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  message_id    text NOT NULL REFERENCES core.gmail_messages(message_id),
  parser        text NOT NULL CHECK (parser ~ '^[a-z_]{2,30}$'),          -- どのショップの読み方で読んだか
  supplier_name text NOT NULL CHECK (length(supplier_name) BETWEEN 1 AND 100),
  order_no      text NOT NULL CHECK (order_no ~ '^[0-9A-Z-]{3,40}$'),
  event         text NOT NULL CHECK (event IN ('shipped', 'delivered')),
  carrier       text CHECK (carrier IN ('yamato','sagawa','japanpost','seino','amazon','other')),
  tracking_no   text CHECK (tracking_no ~ '^[0-9A-Z]{6,30}$'),
  occurred_at   timestamptz NOT NULL,                                     -- メールを受け取った時刻
  status        text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'applied', 'skipped')),
  purchase_id   bigint REFERENCES core.purchases(id),
  applied_at    timestamptz,
  note          text CHECK (length(note) <= 200),
  created_at    timestamptz NOT NULL DEFAULT now(),
  -- 発送には運送会社と追跡番号が要る。配達済みには持たない
  CHECK (CASE event WHEN 'shipped' THEN carrier IS NOT NULL AND tracking_no IS NOT NULL
                    ELSE carrier IS NULL AND tracking_no IS NULL END),
  CHECK ((status = 'applied') = (purchase_id IS NOT NULL AND applied_at IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (message_id, order_no, tracking_no)
);
CREATE INDEX ON core.purchase_mail_events (order_no) WHERE status = 'waiting';
CREATE INDEX ON core.purchase_mail_events (created_at DESC);

CREATE TRIGGER audit_purchase_mail_events AFTER INSERT OR UPDATE OR DELETE ON core.purchase_mail_events
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

GRANT SELECT, INSERT, UPDATE ON core.purchase_mail_events TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.purchase_mail_events_id_seq TO zb_app;
GRANT SELECT ON core.purchase_mail_events TO zb_auditor;

COMMIT;
