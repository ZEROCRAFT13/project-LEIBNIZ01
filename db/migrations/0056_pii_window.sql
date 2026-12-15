-- =====================================================================
-- 個人情報の窓口（仕様書 2章・8章、CLAUDE.md ルール2）。受信箱（F2）の土台
--   ・問い合わせの本文・件名・相手（名前・アドレス）は個人情報なので、暗号化して pii にだけ置く
--     （暗号の鍵は Secret Manager の pii-enc-key、検索用の HMAC の鍵は pii-hash-key。アプリのコードには書かない）
--   ・pii を読み書きするのは専用の利用者 zb_pii だけ。アプリ本体（zb_app）は pii を読めない
--   ・メールの取り込みは個人情報を扱う処理なので、zb_pii が会話（core.conversations）とメッセージ（core.messages）も作る
--   ・core.conversations.subject（件名）には何も入れない（件名に名前が入ることがあるため。件名は pii.conversation_headers に暗号化して置く）
-- =====================================================================
BEGIN;

-- 件名と相手（差出人の名前・アドレス、LINE の表示名など）。相手の HMAC で同じ人の会話をまとめる
CREATE TABLE pii.conversation_headers (
  conversation_id   bigint PRIMARY KEY REFERENCES core.conversations(id),
  subject_enc       bytea,
  counterpart_enc   bytea,
  counterpart_hash  bytea,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON pii.conversation_headers (counterpart_hash);
CREATE TRIGGER audit_conversation_headers AFTER INSERT OR UPDATE OR DELETE ON pii.conversation_headers
  FOR EACH ROW EXECUTE FUNCTION audit.record('conversation_id');

-- 件名は core に置かない
ALTER TABLE core.conversations ADD CONSTRAINT conversations_no_subject CHECK (subject IS NULL);

-- 個人情報の窓口が、取り込んだ会話とメッセージを作る（本文は pii.message_bodies）
GRANT INSERT, UPDATE ON core.conversations, core.messages TO zb_pii;
GRANT USAGE, SELECT ON SEQUENCE core.conversations_id_seq, core.messages_id_seq TO zb_pii;
GRANT SELECT, INSERT, UPDATE, DELETE ON pii.conversation_headers TO zb_pii;

COMMIT;
