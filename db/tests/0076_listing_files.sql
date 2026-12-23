-- ---------- 商品画像と素材（0076_listing_files） ----------
SET ROLE zb_app;
SET app.actor_kind = 'system';
INSERT INTO core.listing_files (name, purpose, storage_uri, content_type, bytes, sha256, kind, uploaded_by)
SELECT 'hero_SCHEMA-1_ab12.jpg', 'product', 'local:aa/' || repeat('a', 64) || '.jpg', 'image/jpeg', 1000, repeat('a', 64), 'hero', id FROM core.users ORDER BY id LIMIT 1;
SELECT pg_temp.check((SELECT count(*) = 1 FROM core.listing_files WHERE name = 'hero_SCHEMA-1_ab12.jpg'), '商品画像を記録できる');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_files (name, purpose, storage_uri, content_type, bytes, sha256, uploaded_by)
  SELECT '../etc/passwd.jpg', 'product', 'x', 'image/jpeg', 1, repeat('a', 64), id FROM core.users LIMIT 1$$, '画像の名前にパスの記号');
SELECT pg_temp.expect_error($$INSERT INTO core.listing_files (name, purpose, storage_uri, content_type, bytes, sha256, uploaded_by)
  SELECT 'x.pdf', 'product', 'x', 'application/pdf', 1, repeat('a', 64), id FROM core.users LIMIT 1$$, '画像でないファイル');
SELECT pg_temp.expect_error($$DELETE FROM core.listing_files$$, '商品画像の記録を消す');
RESET app.actor_kind;
RESET ROLE;

