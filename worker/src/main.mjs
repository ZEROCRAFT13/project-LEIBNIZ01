import { loadConfig } from "./lib.mjs";
import { createWorker } from "./worker.mjs";

// systemd から動かす入口。設定は環境変数（/etc/zerobit-worker/<環境>.env）から読む。

let config;
try {
  config = loadConfig(process.env);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
}
const stop = new AbortController();
for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => stop.abort());
await createWorker(config).run(stop.signal);
