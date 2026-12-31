-- =====================================================================
-- 検査成績書（仕様書 F13）：③の最終確認のチェック項目に「検査成績書を箱に入れた」を足す
--   項目の並びはほかを変えない。もう同じ項目があれば何もしない
-- =====================================================================
BEGIN;
SET LOCAL app.actor_kind = 'system';
UPDATE core.settings
   SET value = jsonb_set(value, '{final}', (value -> 'final') || '[{"label": "検査成績書を刷って箱に入れた", "na": true}]'::jsonb)
 WHERE key = 'inspection.checklist' AND jsonb_typeof(value -> 'final') = 'array'
   AND NOT value -> 'final' @> '[{"label": "検査成績書を刷って箱に入れた"}]'::jsonb;
COMMIT;
