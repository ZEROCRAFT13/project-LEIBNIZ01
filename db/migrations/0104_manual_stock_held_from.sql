-- =====================================================================
-- 仕入れの記録なしで在庫に入れた部品が、前の月の末にもうあったかを残す（仕様書 F7「在庫の評価（棚卸）」）
--   ・締めた月の評価は変えない（0038）。入力が月の締めに間に合わなかった分は、この印で集めて、締めた額と並べて出す
--   ・held_from_month：この月の末には、もうあった（月の1日で持つ）。空なら、前の月の評価には足さない
--   ・ほかの列と同じく、登録したあとは書き換えられない（0094 の manual_stock_entries_guard）
-- =====================================================================

BEGIN;

ALTER TABLE core.manual_stock_entries
  ADD COLUMN held_from_month date,
  ADD CONSTRAINT manual_stock_entries_held_from CHECK (
    extract(day FROM held_from_month) = 1
    AND held_from_month < date_trunc('month', created_at AT TIME ZONE 'Asia/Tokyo'));

COMMIT;
