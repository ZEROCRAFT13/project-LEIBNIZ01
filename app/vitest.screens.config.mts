import { mergeConfig } from "vitest/config";
import base from "./vitest.config.mjs";

// 画面を本物の Chrome で開くテスト（*.screen.ts）。リポジトリの一番上で `npm run build` のあとに `npm run test:screens` で流す。
// `npm test`（*.test.ts）には入らない。DB は、同じ file-db.ts がファイルごとに写しを用意する
const config = mergeConfig(base, {
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // 1ファイルの中で画面を同時に開くので、ファイルは1つずつ流す（アプリと Chrome を、いくつも同時に動かさない）
    maxWorkers: 1,
    // describe.concurrent のとき、1ファイルの中で同時に開く画面の数
    maxConcurrency: 4,
  },
});
// mergeConfig は include を足し合わせるので、ここで入れ替える
config.test.include = ["src/test/screens/**/*.screen.ts"];

export default config;
