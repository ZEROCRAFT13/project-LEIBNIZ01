-- =====================================================================
-- 出品台帳（F15）：在庫ファイル（Amazon のテンプレート）と、書き出しの記録
--   ・テンプレートの Excel そのものは書類と同じ置き場所。info に読み取った結果（見出し・列・選択肢・必須・既定値）を持つ
--   ・書き出したファイルも同じ置き場所に残し、記録から取り出せる（人がセラーセントラルでアップロードする。SP-API では送らない）
--   ・rows … 書き出した行 [[SKU, 新規/更新/削除, 売価]]（前回の売価との比較と「登録の取り消し」に使う）
-- =====================================================================
BEGIN;

CREATE TABLE core.listing_templates (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_name    text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 200),
  storage_uri  text NOT NULL CHECK (length(storage_uri) <= 300),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  fp           text NOT NULL CHECK (length(fp) <= 60),            -- 列の並びの要約（同じ形のテンプレートか）
  info         jsonb NOT NULL CHECK (jsonb_typeof(info) = 'object'),
  uploaded_by  bigint NOT NULL REFERENCES core.users(id),
  uploaded_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE core.listing_settings
  ADD COLUMN template_id bigint REFERENCES core.listing_templates(id),   -- いま使うテンプレート
  ADD COLUMN price_ok_fp text CHECK (length(price_ok_fp) <= 60),          -- 売価を書く列を人が確かめたテンプレート（fp）
  ADD COLUMN default_modes jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(default_modes) = 'object');  -- Amazon 側の既定値を書くか（列 → on/off）

CREATE TABLE core.listing_exports (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exported_at  timestamptz NOT NULL DEFAULT now(),
  exported_by  bigint NOT NULL REFERENCES core.users(id),
  template_id  bigint NOT NULL REFERENCES core.listing_templates(id),
  preset       text NOT NULL CHECK (preset IN ('new', 'price', 'regroup', 'title', 'desc', 'image', 'all')),
  file_name    text NOT NULL CHECK (length(file_name) <= 200),
  storage_uri  text NOT NULL CHECK (length(storage_uri) <= 300),
  row_count    integer NOT NULL CHECK (row_count >= 0),
  priced       integer NOT NULL CHECK (priced >= 0),
  rows         jsonb NOT NULL CHECK (jsonb_typeof(rows) = 'array'),
  undone_at    timestamptz                                             -- 「登録を取り消す」を押した
);
CREATE INDEX ON core.listing_exports (exported_at DESC);

CREATE TRIGGER audit_listing_templates AFTER INSERT OR UPDATE OR DELETE ON core.listing_templates FOR EACH ROW EXECUTE FUNCTION audit.record('id');
CREATE TRIGGER audit_listing_exports AFTER INSERT OR UPDATE OR DELETE ON core.listing_exports FOR EACH ROW EXECUTE FUNCTION audit.record('id');

GRANT SELECT, INSERT ON core.listing_templates TO zb_app;
GRANT SELECT, INSERT, UPDATE (undone_at) ON core.listing_exports TO zb_app;
GRANT USAGE, SELECT ON SEQUENCE core.listing_templates_id_seq, core.listing_exports_id_seq TO zb_app;
GRANT SELECT ON core.listing_templates, core.listing_exports TO zb_auditor;

COMMIT;
