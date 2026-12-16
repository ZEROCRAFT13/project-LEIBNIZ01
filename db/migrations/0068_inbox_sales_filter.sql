-- =====================================================================
-- 受信箱（F2・P2）：営業メールの除外。ルールとローカルLLMで判定し、除外の理由を出す
--   ・除外は「迷惑メール」（status = 'spam'）にする。だれが決めたか（人・ルール・AI）と理由（決まった言葉）を残す
--   ・理由には、メールの文面を入れない（決まった言葉だけ。短く）
--   ・人の操作を次の判定に使う：「受信箱に戻す」→ その送り主は除外しない、「迷惑メールにする」→ その送り主は次から除外する
--     送り主はアドレスの HMAC（pii.conversation_headers.counterpart_hash と同じ）で覚える。個人情報の区画に置く
--   ・注文番号・管理番号を含むもの、既存のお客様・仕入先・前に返信した相手からのものは除外しない（アプリで判定）
-- =====================================================================
BEGIN;

ALTER TABLE core.conversations
  ADD COLUMN spam_source text CHECK (spam_source IN ('human', 'rule', 'ai')),
  ADD CONSTRAINT conversations_spam_source CHECK ((status = 'spam') = (spam_source IS NOT NULL) OR (status <> 'spam' AND spam_source IS NULL)),
  ADD CONSTRAINT conversations_spam_reason_short CHECK (length(spam_reason) <= 60);
-- 今までの人の「迷惑メール」は、人が決めたもの
UPDATE core.conversations SET spam_source = 'human' WHERE status = 'spam' AND spam_source IS NULL;
ALTER TABLE core.conversations DROP CONSTRAINT conversations_spam_source;
ALTER TABLE core.conversations ADD CONSTRAINT conversations_spam_source CHECK ((status = 'spam') = (spam_source IS NOT NULL));

CREATE TABLE pii.inbox_senders (
  counterpart_hash bytea PRIMARY KEY CHECK (length(counterpart_hash) = 32),
  verdict          text NOT NULL CHECK (verdict IN ('allow', 'block')),
  set_by           bigint REFERENCES core.users(id),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER audit_inbox_senders AFTER INSERT OR UPDATE OR DELETE ON pii.inbox_senders
  FOR EACH ROW EXECUTE FUNCTION audit.record('counterpart_hash');

GRANT SELECT, INSERT, UPDATE, DELETE ON pii.inbox_senders TO zb_pii;

COMMIT;
