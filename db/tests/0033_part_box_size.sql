-- ---------- 箱の容積と重さ（0033_part_box_size） ----------
SET ROLE zb_app;
UPDATE core.part_models SET box_volume_ml = 1500, box_weight_g = 350 WHERE id = 3;
SELECT pg_temp.check((SELECT box_volume_ml = 1500 AND box_weight_g = 350 FROM core.part_models WHERE id = 3), '箱の容積と重さを持てる');
SELECT pg_temp.expect_error($$UPDATE core.part_models SET box_volume_ml = 0 WHERE id = 3$$, '容積が0');
SELECT pg_temp.expect_error($$UPDATE core.part_models SET box_weight_g = -1 WHERE id = 3$$, '重さがマイナス');
RESET ROLE;

