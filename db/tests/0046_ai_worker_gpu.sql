-- ---------- GPU の見張り（0046_ai_worker_gpu） ----------
SET ROLE zb_app;
UPDATE core.ai_workers SET last_gpu_share = 0.5 WHERE name = 'zc-llm01';
SELECT pg_temp.expect_error($$UPDATE core.ai_workers SET last_gpu_share = 1.5 WHERE name = 'zc-llm01'$$, 'GPU に載っている割合が1を超える');
RESET ROLE;

