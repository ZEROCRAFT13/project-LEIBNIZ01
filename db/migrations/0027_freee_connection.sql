-- =====================================================================
-- freee との接続（仕様書 F8。「freee API 連携の手順書」）
--   ・接続は1つだけ（有効なものは1つ）。事業所 ID と名前、だれがいつつないだか、最後に更新できた時刻
--   ・リフレッシュトークンは一度使うと新しいものに置き換わる（90日有効）。暗号化して auth に置き、
--     監査ログには値を残さない（auth スキーマは監査ログで値を伏せる）
--   ・アクセストークン（6時間）は保存しない。使うたびにリフレッシュトークンから取り直す
--   ・更新に失敗したら status = 'needs_reauth'。画面からつなぎ直す
-- =====================================================================

BEGIN;

ALTER TABLE core.integration_runs DROP CONSTRAINT integration_runs_kind_check;
ALTER TABLE core.integration_runs ADD CONSTRAINT integration_runs_kind_check
  CHECK (kind IN ('amazon_orders', 'db_backup', 'restore_test', 'amazon_fba', 'amazon_finance', 'freee_keepalive'));

CREATE TABLE core.freee_connections (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id        bigint NOT NULL CHECK (company_id > 0),
  company_name      text NOT NULL CHECK (length(company_name) BETWEEN 1 AND 200),
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'needs_reauth', 'disconnected')),
  connected_by      bigint NOT NULL REFERENCES core.users(id),
  connected_at      timestamptz NOT NULL DEFAULT now(),
  last_refreshed_at timestamptz,
  last_error        text CHECK (length(last_error) <= 300),
  disconnected_at   timestamptz,
  CHECK ((status = 'disconnected') = (disconnected_at IS NOT NULL))
);
-- 使える（または、つなぎ直しを待つ）接続は1つだけ
CREATE UNIQUE INDEX freee_connections_one_live ON core.freee_connections ((true)) WHERE status <> 'disconnected';

CREATE TRIGGER audit_freee_connections AFTER INSERT OR UPDATE OR DELETE ON core.freee_connections
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

CREATE TABLE auth.freee_tokens (
  connection_id     bigint PRIMARY KEY REFERENCES core.freee_connections(id),
  refresh_token_enc text NOT NULL CHECK (refresh_token_enc ~ '^v1:[A-Za-z0-9_-]+$'),  -- AES-256-GCM（鍵は Secret Manager）
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_freee_tokens AFTER INSERT OR UPDATE OR DELETE ON auth.freee_tokens
  FOR EACH ROW EXECUTE FUNCTION audit.record('connection_id');

GRANT SELECT, INSERT, UPDATE ON core.freee_connections TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.freee_connections_id_seq TO zb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON auth.freee_tokens TO zb_app;
GRANT SELECT ON core.freee_connections TO zb_pii, zb_auditor;

COMMIT;
