-- =====================================================================
-- 高画質の書類カメラ（仕様書 F3）：PC の合図でスマホが撮り、写真を PC に渡すまでの一時の置き場
--   ・camera_phones … 撮影用のページを開いているスマホ（人ごとに1台）。最後に合図を聞きに来た時刻
--   ・camera_shots  … 撮る合図と、撮った写真。PC が受け取ったら消す。残っても5分で消す（lib/doc-camera）
--   ・書類として残すのは、PC で確かめて保存したものだけ（core.documents）。ここは記録ではないので、
--     監査ログを付けず、失っても困らないので UNLOGGED にする（大阪への複製にも入らない）
-- =====================================================================
BEGIN;

CREATE UNLOGGED TABLE core.camera_phones (
  user_id  bigint PRIMARY KEY REFERENCES core.users(id),
  seen_at  timestamptz NOT NULL DEFAULT now()
);

CREATE UNLOGGED TABLE core.camera_shots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     bigint NOT NULL UNIQUE REFERENCES core.users(id), -- 1人が同時に頼めるのは1枚
  created_at  timestamptz NOT NULL DEFAULT now(),
  photo       bytea CHECK (octet_length(photo) BETWEEN 1 AND 20971520), -- 書類の上限と同じ20MB
  mime_type   text CHECK (mime_type IN ('image/jpeg', 'image/png')),
  error       text CHECK (length(error) BETWEEN 1 AND 200),
  CHECK ((photo IS NULL) = (mime_type IS NULL)),
  CHECK (photo IS NULL OR error IS NULL)
);

GRANT SELECT, INSERT, UPDATE ON core.camera_phones TO zb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.camera_shots TO zb_app;

COMMIT;
