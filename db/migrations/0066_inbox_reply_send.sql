-- =====================================================================
-- 受信箱（F2）：返信を書いて、人が承認して送る（ルール4）
--   ・返信は core.messages（direction = 'out'）に下書きとして作り、本文は pii.message_bodies に暗号化して置く
--   ・「承認して送る」を押した人を approved_by に残し、Gmail で、受け取ったアドレスから同じスレッドに送る
--     （Amazon の購入者メッセージは、通知メールの中継アドレスへ、登録アドレスから返す）
--   ・送るメールの Message-ID を先に決めて残し、送ったかどうか分からなくなったときは Gmail で探してから送り直す（二重に送らない）
--   ・送るには Gmail の送信の許可（gmail.send）が要る。つないだときに許可されたかを残す
-- =====================================================================
BEGIN;

ALTER TABLE core.gmail_connections ADD COLUMN can_send boolean NOT NULL DEFAULT false;

ALTER TABLE core.messages
  ADD COLUMN rfc822_message_id text CHECK (rfc822_message_id ~ '^<[A-Za-z0-9._%+-]{5,120}@[A-Za-z0-9.-]{3,120}>$'),
  ADD COLUMN send_error        text CHECK (length(send_error) <= 300),
  ADD COLUMN sent_by           bigint REFERENCES core.users(id),
  -- 外に出すもの（承認・送信済み）は、人の承認が要る（LINE の定型の自動応答だけは別）
  ADD CONSTRAINT messages_out_needs_approval CHECK (
    direction = 'in' OR author_kind = 'auto_reply' OR status NOT IN ('approved', 'sent') OR (approved_by IS NOT NULL AND approved_at IS NOT NULL)),
  ADD CONSTRAINT messages_sent_at CHECK (direction = 'in' OR status <> 'sent' OR sent_at IS NOT NULL);

-- 1つの会話に、書きかけ（下書き・承認済みで送る途中）の返信は1つだけ
CREATE UNIQUE INDEX messages_one_open_reply ON core.messages (conversation_id)
  WHERE direction = 'out' AND status IN ('draft', 'approved');
CREATE UNIQUE INDEX messages_rfc822_uq ON core.messages (rfc822_message_id) WHERE rfc822_message_id IS NOT NULL;

-- 送った・破棄した返信は変えない。届いたメッセージも変えない
CREATE FUNCTION core.messages_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'メッセージは消せません';
  END IF;
  IF OLD.direction = 'in' AND (NEW.status, NEW.direction, NEW.conversation_id) IS DISTINCT FROM (OLD.status, OLD.direction, OLD.conversation_id) THEN
    RAISE EXCEPTION '届いたメッセージは変えられません';
  END IF;
  IF OLD.direction = 'out' AND OLD.status IN ('sent', 'discarded') THEN
    RAISE EXCEPTION '送った・破棄した返信は変えられません';
  END IF;
  IF OLD.rfc822_message_id IS NOT NULL AND NEW.rfc822_message_id IS DISTINCT FROM OLD.rfc822_message_id THEN
    RAISE EXCEPTION '送るメールの Message-ID は変えられません';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER messages_guard BEFORE UPDATE OR DELETE ON core.messages
  FOR EACH ROW EXECUTE FUNCTION core.messages_guard();

-- 送った返信の本文は変えない・消さない（承認したあとに中身を変えて送ることはできない）
CREATE FUNCTION pii.message_bodies_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  SELECT status INTO st FROM core.messages WHERE id = OLD.message_id;
  IF st IN ('sent', 'received', 'approved') THEN
    RAISE EXCEPTION '送った・送る途中の返信と、届いたメッセージの本文は変えられません';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER message_bodies_guard BEFORE UPDATE OR DELETE ON pii.message_bodies
  FOR EACH ROW EXECUTE FUNCTION pii.message_bodies_guard();

COMMIT;
