-- ---------- 出品用の部品と型番（0075_listing_part_models） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('memory', 'SCHEMA', 'SCH-MEM-16', 'テストメモリ 16GB', false) ON CONFLICT DO NOTHING;
INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('gpu', 'SCHEMA', 'SCH-GPU-1', 'テストGPU', true) ON CONFLICT DO NOTHING;
INSERT INTO core.listing_part_models (listing_part_id, part_model_id)
SELECT p.id, m.id FROM core.listing_parts p, core.part_models m WHERE p.key = 'schema-p1' AND m.model_no = 'SCH-MEM-16';
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_part_models x JOIN core.listing_parts p ON p.id = x.listing_part_id WHERE p.key = 'schema-p1'), '出品用の部品に型番をひもづけられる');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_part_models (listing_part_id, part_model_id)
  SELECT p.id, m.id FROM core.listing_parts p, core.part_models m WHERE p.key = 'schema-p1' AND m.model_no = 'SCH-GPU-1'$$, '種類のちがう型番をひもづける');
RESET app.actor_kind;
RESET ROLE;

