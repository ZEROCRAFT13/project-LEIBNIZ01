-- =====================================================================
-- お客様の本人確認（仕様書 F4）：メールに届く6桁の確認コードと、お客様用のログイン
--   ・社内用のログイン（auth.sessions・auth.devices）とは完全に分ける。読み書きできるのは個人情報の窓口（zb_pii）だけ
--   ・コードとログインの鍵は、HMAC・ハッシュだけを置く（もとの値はどこにも残さない）。アドレスは HMAC で照合する
--   ・コードは10分・5回まで。古いコードの行は、アプリが7日で消す
-- =====================================================================
BEGIN;

CREATE TABLE pii.customer_codes (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email_hash  bytea NOT NULL CHECK (length(email_hash) = 32),
  unit_id     bigint NOT NULL REFERENCES core.units(id),     -- どの個体のページから頼んだか（回数の制限に使う）
  code_hash   bytea NOT NULL CHECK (length(code_hash) = 32),
  attempts    integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX ON pii.customer_codes (email_hash, created_at DESC);
CREATE INDEX ON pii.customer_codes (unit_id, created_at DESC);
CREATE INDEX ON pii.customer_codes (created_at);

CREATE TABLE pii.customer_sessions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  token_hash  bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  customer_id bigint NOT NULL REFERENCES core.customers(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX ON pii.customer_sessions (customer_id) WHERE revoked_at IS NULL;

-- 個人情報の取り扱いに同意した日時
ALTER TABLE pii.customer_profiles ADD COLUMN privacy_agreed_at timestamptz;

GRANT SELECT, INSERT, UPDATE, DELETE ON pii.customer_codes, pii.customer_sessions TO zb_pii;
GRANT USAGE, SELECT ON SEQUENCE pii.customer_codes_id_seq, pii.customer_sessions_id_seq TO zb_pii;

COMMIT;
