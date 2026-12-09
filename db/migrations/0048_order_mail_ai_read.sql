-- 読めなかったショップのメールを、ローカルLLMに読ませる（AIゲートウェイの仕事 read_order_mail）。
--   ・本文は持たないので、ローカルLLMが取りに来たときに Gmail から読み直して渡す
--   ・仕事の対象にするため、メールの記録に番号（id）を付ける（Gmail の ID は文字なので ai_jobs.subject_id に入らない）
--   ・shop：どのショップのメールらしいか（読み方と仕入先を決める。モデルには決めさせない）
--   ・ai_read_at：ローカルLLMが読んだ時刻
BEGIN;

ALTER TABLE core.gmail_messages
  ADD COLUMN id         bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN shop       text CHECK (shop IN ('ドスパラ', 'Joshin web', 'Amazon.co.jp', 'ソフマップ', 'コジマネット', 'アプライドネット')),
  ADD COLUMN ai_read_at timestamptz;
ALTER TABLE core.gmail_messages ADD CONSTRAINT gmail_messages_id_key UNIQUE (id);

COMMIT;
