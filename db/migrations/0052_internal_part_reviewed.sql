-- 予備のまま長く動いていない自社用の部品の見直し（仕様書 F7「自社用の部品」）。
--   ・予備（機器に付いていない）のまま、最後に動かした・見直した日から決めた日数（180日）たった部品を、毎日の見回りで ToDo にする
--   ・「まだ予備として持つ」を押すと見直した日（reviewed_at）が入り、また決めた日数のあいだは知らせない
BEGIN;

ALTER TABLE core.internal_parts ADD COLUMN reviewed_at timestamptz;

COMMIT;
