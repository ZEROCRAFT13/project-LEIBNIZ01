-- ---------- 機種の種類：PC と部品の出品（0055_sku_kind） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.check((SELECT bool_and(kind = 'pc') FROM core.skus), '前からある機種は PC');
SELECT pg_temp.expect_error($$UPDATE core.skus SET kind = 'bundle' WHERE code = (SELECT min(code) FROM core.skus)$$, '機種の種類に決まっていない値');
SELECT pg_temp.expect_error(
  $$UPDATE core.skus SET kind = 'parts' WHERE id = (SELECT sku_id FROM core.units LIMIT 1)$$,
  '個体のある機種を部品の出品に切り替える');
RESET app.actor_kind;
RESET ROLE;

