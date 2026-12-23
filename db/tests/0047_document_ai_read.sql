-- ---------- 書類の読み取り（0047_document_ai_read） ----------
SET ROLE zb_app;
SELECT pg_temp.expect_error(
  $$UPDATE core.documents SET ai_fields = ARRAY['storage_uri'] WHERE id = (SELECT min(id) FROM core.documents)$$,
  'AI が入れた項目に、決まっていない名前を入れる');
RESET ROLE;

