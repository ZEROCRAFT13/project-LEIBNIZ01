import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// テストは リポジトリの一番上で `npm test` から動かす
// （アプリ用のテストDBを作り直し、DATABASE_URL を渡してから vitest を起動する）。
// DB を使うテストには、ファイルごとにその写しを用意する（src/test/file-db.ts）
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // "server-only" はテストでは読み込めないので空のファイルに置き換える
      "server-only": fileURLToPath(new URL("./src/test/empty.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./src/test/file-db.ts"],
    // ファイルごとに DB が分かれているので、同時に流せる。
    // DB への接続は1ファイルで最大8つほど（アプリ用5＋個人情報用3）。PostgreSQL の上限（100）に余裕を残して4つまで
    maxWorkers: 4,
  },
});
