-- =====================================================================
-- 新しい広告：Claude が設定を考えた下書き（仕様書 F14）
--   ・Claude が考えるのは、名前に使う商品のまとまりの呼び名・キーワードと一致の種類・考えの説明だけ。予算・入札はプログラムが計算する（ルール5）
--   ・考えの説明（ai_note）と、その呼び出しの記録（ai_call_id → core.ai_calls）を下書きに残す。作るのは代表が承認したとき（ルール4）
-- =====================================================================
BEGIN;

ALTER TABLE core.ad_campaign_drafts
  ADD COLUMN ai_note    text CHECK (length(ai_note) <= 600),
  ADD COLUMN ai_call_id bigint REFERENCES core.ai_calls(id),
  ADD CONSTRAINT ad_campaign_drafts_ai_note CHECK (ai_note IS NULL OR ai_call_id IS NOT NULL);

COMMIT;
