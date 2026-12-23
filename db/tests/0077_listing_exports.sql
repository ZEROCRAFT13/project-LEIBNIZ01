-- ---------- 在庫ファイルと書き出しの記録（0077_listing_exports） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.listing_templates (file_name, storage_uri, sha256, fp, info, uploaded_by)
SELECT 'schema.xlsx', 'local:aa/' || repeat('b', 64) || '.xlsx', repeat('b', 64), 'f1-10', '{"columns": []}', id FROM core.users ORDER BY id LIMIT 1;
INSERT INTO core.listing_exports (exported_by, template_id, preset, file_name, storage_uri, row_count, priced, rows)
SELECT u.id, t.id, 'new', 'amazon_new.xlsx', 'x', 1, 1, '[["SCHEMA-1", "create", 159800]]' FROM core.users u, core.listing_templates t WHERE t.file_name = 'schema.xlsx' ORDER BY u.id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_exports WHERE file_name = 'amazon_new.xlsx'), '書き出しを記録できる');
SELECT pg_temp.expect_error($$UPDATE core.listing_exports SET rows = '[]' WHERE file_name = 'amazon_new.xlsx'$$, '書き出した行の記録を書き換える');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_exports (exported_by, template_id, preset, file_name, storage_uri, row_count, priced, rows)
  SELECT u.id, t.id, 'everything', 'x.xlsx', 'x', 0, 0, '[]' FROM core.users u, core.listing_templates t LIMIT 1$$, '決まっていない書き出しの種類');
UPDATE core.listing_exports SET undone_at = now() WHERE file_name = 'amazon_new.xlsx';
SELECT pg_temp.check((SELECT undone_at IS NOT NULL FROM core.listing_exports WHERE file_name = 'amazon_new.xlsx'), '登録の取り消しを記録できる');
RESET app.actor_kind;
RESET ROLE;

