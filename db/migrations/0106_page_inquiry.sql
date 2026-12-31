-- 製品のページ（QR）からのお問い合わせを、受信箱で受ける（仕様書 F2・F4）
--   ・本人確認（メールの確認コード）の済んだお客様と、個体の組ごとに、会話は1つ
--   ・返信は、人が「承認して送る」を押すと、そのページに出る。本文・件名・相手は、ほかのチャネルと同じく pii に置く
BEGIN;

ALTER TABLE core.conversations DROP CONSTRAINT conversations_channel_check;
ALTER TABLE core.conversations ADD CONSTRAINT conversations_channel_check CHECK (channel IN ('line', 'amazon', 'gmail', 'page'));
-- だれの、どの個体のことかが、かならず分かる
ALTER TABLE core.conversations ADD CONSTRAINT conversations_page_owner CHECK (channel <> 'page' OR (customer_id IS NOT NULL AND unit_id IS NOT NULL));
CREATE UNIQUE INDEX conversations_page_uq ON core.conversations (unit_id, customer_id) WHERE channel = 'page';

COMMIT;
