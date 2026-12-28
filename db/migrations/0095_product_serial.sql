-- =====================================================================
-- 製品シリアル（仕様書 F3・F4）：お客様が製品登録や問い合わせで使う、1台ごとの推測されにくい番号
--   ・12文字。数字と英大文字のうち、読みまちがえやすい 0・O・1・I を除いた32文字から作る
--   ・本体のシールの QR（専用の URL）に入れ、文字でも印字する。管理番号は連番で推測できるので、お客様の確認には使わない
--   ・今ある個体にも、ここで1台ずつちがう番号が付く
--   ・label_printed_serial … 本体のシールに最後に刷った製品シリアル。空か、今の番号とちがえば、刷り直しが要る
--     （これより前に刷ったシールには製品シリアルが入っていないので、空のまま）
-- =====================================================================
BEGIN;

CREATE FUNCTION core.new_product_serial() RETURNS text
LANGUAGE sql VOLATILE AS $$
  SELECT string_agg(substr('23456789ABCDEFGHJKLMNPQRSTUVWXYZ', (get_byte(r.b, i) & 31) + 1, 1), '' ORDER BY i)
    FROM (SELECT gen_random_bytes(12) AS b) r, generate_series(0, 11) AS i
$$;

ALTER TABLE core.units
  ADD COLUMN product_serial text NOT NULL UNIQUE DEFAULT core.new_product_serial()
    CHECK (product_serial ~ '^[2-9A-HJ-NP-Z]{12}$'),
  ADD COLUMN label_printed_serial text;

COMMIT;
