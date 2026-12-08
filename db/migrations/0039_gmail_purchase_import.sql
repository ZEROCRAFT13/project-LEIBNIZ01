-- =====================================================================
-- 仕入れ用のアドレス（Google Workspace）に届く注文確認メールを Gmail から読み、仕入れの下書きを作る（仕様書 F3）
--   ・Gmail は読むだけ（gmail.readonly）。つなぐのは1つのアドレスだけ（使える接続は1つ）
--   ・リフレッシュトークンは暗号化して auth に置く（監査ログでは値を伏せる）
--   ・読んだメールは Gmail のメールの ID と結果だけを残す（本文・件名・差出人は残さない。宛名・住所が入るため）
--   ・下書きを作れたものは下書きの番号を残す。同じメールは二度読まない
-- =====================================================================

BEGIN;

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance', 'freee_keepalive',
                  'freee_statements', 'gmail_purchases'));

CREATE TABLE core.gmail_connections (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email             text NOT NULL CHECK (email ~ '^[^@\s]+@[^@\s]+$' AND length(email) <= 200),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reauth', 'disconnected')),
  connected_by      bigint NOT NULL REFERENCES core.users(id),
  connected_at      timestamptz NOT NULL DEFAULT now(),
  last_read_at      timestamptz,
  last_error        text CHECK (length(last_error) <= 300),
  disconnected_at   timestamptz,
  CHECK ((status = 'disconnected') = (disconnected_at IS NOT NULL))
);
CREATE UNIQUE INDEX gmail_connections_one_live ON core.gmail_connections ((true)) WHERE status <> 'disconnected';
CREATE TRIGGER audit_gmail_connections AFTER INSERT OR UPDATE OR DELETE ON core.gmail_connections
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE TABLE auth.gmail_tokens (
  connection_id     bigint PRIMARY KEY REFERENCES core.gmail_connections(id),
  refresh_token_enc text NOT NULL CHECK (refresh_token_enc ~ '^v1:[A-Za-z0-9_-]+$'),  -- AES-256-GCM（鍵は Secret Manager）
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_gmail_tokens AFTER INSERT OR UPDATE OR DELETE ON auth.gmail_tokens
  FOR EACH ROW EXECUTE FUNCTION audit.record('connection_id');

CREATE TABLE core.gmail_messages (
  message_id    text PRIMARY KEY CHECK (message_id ~ '^[0-9a-f]{8,32}$'),
  connection_id bigint NOT NULL REFERENCES core.gmail_connections(id),
  received_at   timestamptz,
  result        text NOT NULL CHECK (result IN ('draft', 'not_order', 'duplicate', 'error')),
  draft_id      bigint REFERENCES core.purchase_drafts(id),
  detail        text CHECK (length(detail) <= 200),          -- 結果の説明（本文は入れない）
  processed_at  timestamptz NOT NULL DEFAULT now(),
  CHECK ((result = 'draft') = (draft_id IS NOT NULL))
);
CREATE INDEX ON core.gmail_messages (processed_at DESC);

GRANT SELECT, INSERT, UPDATE ON core.gmail_connections TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.gmail_connections_id_seq TO zb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.gmail_tokens TO zb_app;
GRANT SELECT, INSERT, UPDATE ON core.gmail_messages TO zb_app;
GRANT SELECT ON core.gmail_connections, core.gmail_messages TO zb_auditor;

COMMIT;
