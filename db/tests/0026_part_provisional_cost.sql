-- ---------- 部品の仮の単価（0026_part_provisional_cost） ----------
SET ROLE zb_app;
INSERT INTO core.part_models (category, maker, model_no, name, provisional_cost) VALUES ('gpu', 'TEST', 'PROV-COST-1', '仮の単価つき', 98000);
SELECT pg_temp.expect_error(
  $$UPDATE core.part_models SET provisional_cost = -1 WHERE model_no = 'PROV-COST-1'$$, '仮の単価がマイナス');
SELECT pg_temp.expect_error(
  $$UPDATE core.part_models SET provisional_cost = 10000001 WHERE model_no = 'PROV-COST-1'$$, '仮の単価が1000万円を超える');
RESET ROLE;
SELECT pg_temp.check(
  (SELECT provisional_cost = 98000 FROM core.part_models WHERE model_no = 'PROV-COST-1'), '部品の型番に仮の単価を入れられる');

