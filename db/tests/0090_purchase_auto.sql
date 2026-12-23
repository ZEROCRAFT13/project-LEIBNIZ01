-- ---------- 後仕入れの自動化（0090_purchase_auto） ----------
SELECT pg_temp.check((SELECT count(*) = 3 FROM information_schema.columns WHERE table_schema = 'core' AND table_name = 'purchase_drafts' AND column_name IN ('supplier_name', 'line_hints', 'auto_note')), '下書きに仕入先の名前・明細の見立て・自動で確定した理由がある');
SELECT pg_temp.check((SELECT count(*) = 2 FROM information_schema.columns WHERE table_schema = 'core' AND column_name = 'auto_created' AND table_name IN ('suppliers', 'part_models')), '自動で作った仕入先・部品に印がある');
SET ROLE zb_app;
SET app.actor_kind = 'system';
SELECT pg_temp.expect_error($$UPDATE core.purchase_drafts SET line_hints = '{}'::jsonb WHERE false OR id = (SELECT min(id) FROM core.purchase_drafts)$$, '明細の見立てを配列でない形で入れる');
RESET app.actor_kind;
RESET ROLE;
SELECT pg_temp.check((SELECT pg_get_constraintdef(oid) LIKE '%classify_purchase_lines%' FROM pg_constraint WHERE conname = 'ai_jobs_kind_check'), 'AI の仕事に「仕入れの明細の仕分け」がある');

