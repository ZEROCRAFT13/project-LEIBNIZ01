-- =====================================================================
-- ローカルLLMが GPU で動いているかの見張り
--   worker が取りに来るたびに、Ollama の /api/ps から「使うモデルのうち GPU に載っている割合」を報告する
--   （モデルがまだ載っていなければ空）。1未満なら一部が CPU で動いていて、とても遅い
-- =====================================================================

BEGIN;

ALTER TABLE core.ai_workers
  ADD COLUMN last_gpu_share numeric(4,3) CHECK (last_gpu_share BETWEEN 0 AND 1);

COMMIT;
