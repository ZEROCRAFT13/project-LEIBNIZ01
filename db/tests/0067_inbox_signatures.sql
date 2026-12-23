-- ---------- 受信箱の署名（0067_inbox_signatures） ----------
SELECT pg_temp.check((SELECT count(*) = 2 FROM core.settings WHERE key IN ('inbox.signature.gmail', 'inbox.signature.amazon') AND jsonb_typeof(value) = 'string'), '受信箱の署名の設定がある');

