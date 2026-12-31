-- =====================================================================
-- 受信箱で LINE を受ける（仕様書 F2）
--   ・お客様が LINE で送信を取り消したら、その本文を消す（取り消した日時だけを残す）
--   ・ほかの届いた・送ったメッセージの本文は、これまでどおり変えられない・消せない（0066・0107）
-- =====================================================================
BEGIN;

ALTER TABLE core.messages ADD COLUMN unsent_at timestamptz CHECK (unsent_at IS NULL OR direction = 'in');

-- 取り消せるのは LINE で届いたものだけ。取り消しは戻せない
CREATE FUNCTION core.messages_unsent_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.unsent_at IS NOT NULL OR NOT EXISTS (SELECT 1 FROM core.conversations WHERE id = NEW.conversation_id AND channel = 'line') THEN
    RAISE EXCEPTION '送信の取り消しは、LINE で届いたメッセージに1回だけです';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_unsent_guard BEFORE UPDATE ON core.messages
  FOR EACH ROW WHEN (NEW.unsent_at IS DISTINCT FROM OLD.unsent_at) EXECUTE FUNCTION core.messages_unsent_guard();

CREATE OR REPLACE FUNCTION pii.message_bodies_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text; erasable boolean;
BEGIN
  SELECT m.status, (cv.channel = 'page' AND cu.erased_at IS NOT NULL) OR m.unsent_at IS NOT NULL INTO st, erasable
    FROM core.messages m JOIN core.conversations cv ON cv.id = m.conversation_id LEFT JOIN core.customers cu ON cu.id = cv.customer_id
   WHERE m.id = OLD.message_id;
  IF st IN ('sent', 'received', 'approved') AND NOT (TG_OP = 'DELETE' AND coalesce(erasable, false)) THEN
    RAISE EXCEPTION '送った・送る途中の返信と、届いたメッセージの本文は変えられません';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;

COMMIT;
