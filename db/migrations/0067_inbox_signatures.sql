-- =====================================================================
-- 受信箱（F2）：返信の署名。送るときに本文の最後に付ける（設定 → 受信箱 で決める）
--   ・メール用（Gmail）と Amazon 用を分ける。Amazon の購入者メッセージには URL・メールアドレス・電話番号を書けないため
--   ・会社の情報なので個人情報ではない（core.settings に置く）
-- =====================================================================
BEGIN;

INSERT INTO core.settings (key, value, description) VALUES
  ('inbox.signature.gmail',  '""', '受信箱の返信（メール）の最後に付ける署名'),
  ('inbox.signature.amazon', '""', '受信箱の返信（Amazon の購入者メッセージ）の最後に付ける署名（URL・連絡先は書けない）')
ON CONFLICT (key) DO NOTHING;

COMMIT;
