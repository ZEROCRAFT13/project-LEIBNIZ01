-- =====================================================================
-- 型番ごとに、1個分の箱の容積と重さを持つ（仕様書 F7「原価（管理会計）」）
--   ・輸入の国際送料を部品に振り分ける基準に使う（容積 → なければ重さ → なければ数）
--   ・整数で持つ：容積は mL（画面では L）、重さは g（画面では kg）。分からなければ空
--   ・カートンに何個も入っている部品は、カートンの容積・重さを入数で割った1個分を入れる
-- =====================================================================

BEGIN;

ALTER TABLE core.part_models
  ADD COLUMN box_volume_ml integer CHECK (box_volume_ml > 0 AND box_volume_ml <= 1000000),
  ADD COLUMN box_weight_g  integer CHECK (box_weight_g > 0 AND box_weight_g <= 1000000);

COMMIT;
