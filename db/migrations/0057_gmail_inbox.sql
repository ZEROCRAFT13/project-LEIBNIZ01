-- =====================================================================
-- 受信箱（F2）：問い合わせ用のアドレス（Workspace の別名）に届いたメールを取り込む
--   ・仕入れ用と同じ Gmail のつなぎ方（core.gmail_connections）で読む。読むあて先は GMAIL_INBOX_TO
--   ・取り込みは個人情報の窓口（zb_pii）が行う。会話・メッセージは core、件名・相手・本文は pii に暗号化して置く
--   ・どのメールを読んだか（取り込んだ・取り込まなかった）を Gmail の ID だけで残す。本文・件名・相手は残さない
-- =====================================================================
BEGIN;

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance', 'freee_keepalive',
                  'freee_statements', 'gmail_purchases', 'amazon_ads', 'gmail_inbox'));

CREATE TABLE core.inbox_mails (
  gmail_id     text PRIMARY KEY CHECK (gmail_id ~ '^[0-9a-f]{8,32}$'),
  received_at  timestamptz,
  result       text NOT NULL CHECK (result IN ('imported', 'skipped')),
  -- 取り込まなかった理由（決まった言葉だけ。本文・件名・相手は入れない）
  skip_reason  text CHECK (skip_reason IN ('internal', 'shop', 'amazon_notice', 'auto_sender')),
  message_id   bigint REFERENCES core.messages(id),
  processed_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((result = 'imported') = (message_id IS NOT NULL)),
  CHECK ((result = 'skipped') = (skip_reason IS NOT NULL))
);
CREATE INDEX ON core.inbox_mails (processed_at DESC);

-- 同じメールを2回メッセージにしない
CREATE UNIQUE INDEX messages_gmail_uq ON core.messages (external_message_id)
  WHERE direction = 'in' AND external_message_id IS NOT NULL;

GRANT SELECT ON core.inbox_mails TO zb_app;
GRANT SELECT, INSERT ON core.inbox_mails TO zb_pii;
-- 読み込みの記録（integration_runs）は zb_app が書く。窓口は取り込みだけ

COMMIT;
