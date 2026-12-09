-- =====================================================================
-- AIゲートウェイ：事務所のローカルLLMサーバー（worker）が仕事を取りに来る窓口（仕様書 7章）
--   ・worker は ZERO-BIT に HTTPS で仕事を取りに来て、結果を返す（サーバーに外から入る口は作らない）
--   ・worker ごとに合言葉を発行する。DB には SHA-256 だけを残す（合言葉そのものは残さない）
--   ・モデルの固定：worker が報告したモデル名と ID（digest）を代表が固定する。違う worker には仕事を渡さない
--   ・仕事の中身（入力）は DB に残さない。取りに来たときに元のデータから組み立て、ハッシュだけを残す
--   ・呼び出しは core.ai_calls に、モデル・ID・プロンプトの版と一緒に記録する（ルール3）
-- =====================================================================

BEGIN;

CREATE TABLE core.ai_workers (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name              text NOT NULL UNIQUE CHECK (name ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  token_sha256      text NOT NULL UNIQUE CHECK (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_by        bigint NOT NULL REFERENCES core.users(id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  revoked_at        timestamptz,
  last_seen_at      timestamptz,
  last_model        text CHECK (length(last_model) <= 100),
  last_model_digest text CHECK (last_model_digest ~ '^[0-9a-f]{12,64}$'),
  last_version      text CHECK (length(last_version) <= 40)       -- worker の版
);
CREATE TRIGGER audit_ai_workers AFTER INSERT OR DELETE OR UPDATE OF name, token_sha256, revoked_at ON core.ai_workers
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 使うローカルのモデル（1つだけ）。worker が報告したものを代表が固定する
CREATE TABLE core.ai_local_model (
  id         smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  model      text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  digest     text NOT NULL CHECK (digest ~ '^[0-9a-f]{12,64}$'),
  pinned_by  bigint NOT NULL REFERENCES core.users(id),
  pinned_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_ai_local_model AFTER INSERT OR UPDATE OR DELETE ON core.ai_local_model
  FOR EACH ROW EXECUTE FUNCTION audit.record('id');

-- 仕事の種類を決まったものだけにする。入力のハッシュ・結果（個人情報を入れない）・失敗の理由
ALTER TABLE core.ai_jobs
  -- （draft_reply・read_receipt・classify_mail は 0001 の例にあった、これから作る仕事）
  ADD CONSTRAINT ai_jobs_kind_check CHECK (kind IN ('ping', 'read_document', 'read_order_mail', 'read_receipt', 'draft_reply', 'classify_mail')),
  ADD COLUMN input_sha256 text CHECK (input_sha256 ~ '^[0-9a-f]{64}$'),
  ADD COLUMN result jsonb,          -- 種類ごとにプログラムで決めた項目だけ（個人情報を入れない）
  ADD COLUMN error text CHECK (length(error) <= 300),
  ADD COLUMN created_by bigint REFERENCES core.users(id);

-- 呼び出しの記録は書き換えない（追記のみ）
CREATE TRIGGER ai_calls_append_only BEFORE UPDATE OR DELETE ON core.ai_calls
  FOR EACH ROW EXECUTE FUNCTION core.forbid_change();
ALTER TABLE core.ai_calls ADD COLUMN worker_id bigint REFERENCES core.ai_workers(id),
                          ADD COLUMN output_tokens integer CHECK (output_tokens >= 0);
CREATE INDEX ON core.ai_calls (created_at DESC);

GRANT SELECT, INSERT, UPDATE ON core.ai_workers, core.ai_local_model TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.ai_workers_id_seq TO zb_app;
GRANT SELECT ON core.ai_workers, core.ai_local_model TO zb_auditor, zb_pii;

COMMIT;
