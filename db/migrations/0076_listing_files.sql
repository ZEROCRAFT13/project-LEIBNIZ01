-- =====================================================================
-- 出品台帳（F15）：商品画像と、画像を作る素材（写真・ロゴ）
--   ・ファイルそのものは書類と同じ置き場所（Cloud Storage。中身のハッシュの名前で、上書き・削除しない）。ここは名前と置き場所の対応
--   ・product … Amazon に出す商品画像（作った画像・手で作った画像）。/listing-images/<name> でログインなしで見られる（Amazon が読みに来るため）
--   ・material … 画像を作るための写真・ロゴ。ログインした人だけが見られる
--   ・個人情報は入らない（商品の写真だけ）
-- =====================================================================
BEGIN;

CREATE TABLE core.listing_files (
  name         text PRIMARY KEY CHECK (name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,150}\.(jpg|png|webp)$'),
  purpose      text NOT NULL CHECK (purpose IN ('product', 'material')),
  storage_uri  text NOT NULL CHECK (length(storage_uri) <= 300),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  bytes        integer NOT NULL CHECK (bytes > 0 AND bytes <= 20971520),
  sha256       text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  label        text NOT NULL DEFAULT '' CHECK (length(label) <= 200),   -- 素材の元のファイル名など
  kind         text CHECK (kind IN ('main', 'hero', 'cpu', 'gpu', 'spec', 'manual', 'photo', 'logo')),
  uploaded_by  bigint NOT NULL REFERENCES core.users(id),
  uploaded_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON core.listing_files (purpose, uploaded_at DESC);

CREATE TRIGGER audit_listing_files AFTER INSERT OR UPDATE OR DELETE ON core.listing_files FOR EACH ROW EXECUTE FUNCTION audit.record('name');

GRANT SELECT, INSERT, UPDATE ON core.listing_files TO zb_app;
GRANT SELECT ON core.listing_files TO zb_auditor;

COMMIT;
