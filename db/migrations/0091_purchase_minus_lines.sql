-- =====================================================================
-- 国内の仕入れの値引き・ポイントの行（docs/purchase-fix-design.md。仕様書 F7「原価（管理会計）」）
--   ・purchase_lines.extra_kind：部品以外の行の種類。shipping（送料・手数料）／discount（値引き）／points（ポイント払い）／
--     adjustment（調整）。今までの行は空のまま（送料・手数料など）
--     値引きとポイントは、原価では同じ扱いだが、分けて残す（会計での扱いが変わったときに見分けられるように）
--   ・値引き・ポイント・調整の行だけ、単価をマイナスにできる。部品の行はこれまでどおり 0 以上
--   ・値引きは、送料と同じ決まりで部品の行に振り分ける（マイナスの振り分け）。部品の原価はマイナスにしない
--   ・1個ずつに分ける決まり（余りは先の部品から1円ずつ）を core.share_of にまとめ、マイナスでも合計がぴったり合うようにする
--     プラスの振り分けの結果は、今までと変わらない
-- =====================================================================

BEGIN;

ALTER TABLE core.purchase_lines
  ADD COLUMN extra_kind text CHECK (extra_kind IN ('shipping', 'discount', 'points', 'adjustment')),
  ADD CONSTRAINT purchase_lines_extra_kind_extras CHECK (extra_kind IS NULL OR (part_model_id IS NULL AND cost_kind IS NULL)),
  DROP CONSTRAINT purchase_lines_unit_price_check,
  DROP CONSTRAINT purchase_lines_unit_tax_check,
  DROP CONSTRAINT purchase_lines_alloc_excl_tax_check,
  -- 値引き・ポイントは必ずマイナス、調整はどちらでも（0 は不可）、ほかは 0 以上。消費税の符号は単価とそろえる
  ADD CONSTRAINT purchase_lines_unit_price_sign CHECK (
    CASE coalesce(extra_kind, '')
      WHEN 'discount' THEN unit_price < 0
      WHEN 'points' THEN unit_price < 0
      WHEN 'adjustment' THEN unit_price <> 0
      ELSE unit_price >= 0
    END),
  ADD CONSTRAINT purchase_lines_unit_tax_sign CHECK (CASE WHEN unit_price < 0 THEN unit_tax <= 0 AND unit_tax >= unit_price ELSE unit_tax >= 0 END),
  -- 部品の行の原価（届く数の税抜の本体 ＋ 振り分け）はマイナスにしない。1個も届かない行は、どの部品にも乗らないので見ない
  ADD CONSTRAINT purchase_lines_cost_not_negative CHECK (
    part_model_id IS NULL OR closed_qty = qty OR (qty - closed_qty) * (unit_price - unit_tax) + alloc_excl_tax >= 0);

ALTER TABLE core.part_items
  DROP CONSTRAINT part_items_alloc_cost_check,
  ADD CONSTRAINT part_items_cost_not_negative CHECK (cost_excl_tax + alloc_cost >= 0);

-- 額 p_total を p_n 個に分けたときの、p_k 番目（1から）の額。余りは先のものから1円ずつ。マイナスの額も同じ決まり
CREATE FUNCTION core.share_of(p_total bigint, p_n integer, p_k bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE AS $$
  SELECT sign(p_total)::bigint * (abs(p_total) / p_n + CASE WHEN p_k <= abs(p_total) % p_n THEN 1 ELSE 0 END)
$$;

-- 入荷のときの1個分（0030 を置き換え。マイナスの振り分けにも対応）
CREATE OR REPLACE FUNCTION core.part_items_set_alloc() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_alloc  bigint;
  v_qty    integer;
  v_closed integer;
  v_given  bigint;
  v_count  integer;
  v_rest   bigint;
  v_left   integer;
BEGIN
  IF NEW.purchase_line_id IS NULL THEN
    NEW.alloc_cost := 0;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.purchase_line_id IS NOT DISTINCT FROM OLD.purchase_line_id THEN
    NEW.alloc_cost := OLD.alloc_cost;
    RETURN NEW;
  END IF;
  SELECT alloc_excl_tax, qty, closed_qty INTO v_alloc, v_qty, v_closed FROM core.purchase_lines WHERE id = NEW.purchase_line_id;
  SELECT coalesce(sum(alloc_cost), 0), count(*) INTO v_given, v_count
    FROM core.part_items WHERE purchase_line_id = NEW.purchase_line_id AND id <> NEW.id;
  v_rest := CASE WHEN v_alloc >= 0 THEN greatest(v_alloc - v_given, 0) ELSE least(v_alloc - v_given, 0) END;
  v_left := v_qty - v_closed - v_count;
  NEW.alloc_cost := CASE WHEN v_left <= 0 THEN 0 ELSE core.share_of(v_rest, v_left, 1) END;
  RETURN NEW;
END $$;

-- 届かない分を閉じたときの当て直し（0030 を置き換え）
CREATE OR REPLACE FUNCTION core.purchase_lines_after_close() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_n integer := NEW.qty - NEW.closed_qty;
BEGIN
  IF v_n > 0 THEN
    UPDATE core.part_items p
       SET alloc_cost = x.share
      FROM (SELECT id, core.share_of(NEW.alloc_excl_tax, v_n, row_number() OVER (ORDER BY id)) AS share
              FROM core.part_items WHERE purchase_line_id = NEW.id) x
     WHERE p.id = x.id AND p.alloc_cost <> x.share;
  END IF;
  PERFORM core.refresh_purchase_status(NEW.purchase_id);
  RETURN NULL;
END $$;

-- 行の振り分け額が変わったときの当て直し（0034 を置き換え）
CREATE OR REPLACE FUNCTION core.purchase_lines_spread_alloc() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_n integer := NEW.qty - NEW.closed_qty;
BEGIN
  IF v_n > 0 THEN
    UPDATE core.part_items p
       SET alloc_cost = x.share
      FROM (SELECT id, core.share_of(NEW.alloc_excl_tax, v_n, row_number() OVER (ORDER BY id)) AS share
              FROM core.part_items WHERE purchase_line_id = NEW.id) x
     WHERE p.id = x.id AND p.alloc_cost <> x.share;
  END IF;
  RETURN NULL;
END $$;

GRANT EXECUTE ON FUNCTION core.share_of(bigint, integer, bigint) TO zb_app;

COMMIT;
