// テストファイルごとに、DB を1つずつ用意する（vitest.config.mts の setupFiles。各ファイルの前に動く）。
//
// npm test が作ったひな形の DB（zerobit_apptest）を複製し、接続先をその写しに向ける。
// ほかのファイルが残したデータを拾わないので、流す順番で結果が変わらない。
//   ・写しは、ファイルが終わったら消す。途中で止めて残った分は、次の npm test の始めに消す（scripts/db.mjs）
//   ・複製と削除だけを管理者で行う。テストは今までどおり zb_app・zb_backup・zb_pii でつなぐ
//   ・DB を使うかは、テストのファイルが "@/lib/db" を読み込んでいるかで決める。使わないファイルには複製せず、
//     接続先も渡さない（知らずにひな形へ書き込むより、「DATABASE_URL がありません」で落ちるほうがよい）
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { afterAll, expect } from "vitest";

const URL_KEYS = ["DATABASE_URL", "DATABASE_URL_BACKUP", "DATABASE_URL_PII"] as const;

async function asAdmin(sql: string): Promise<void> {
  const connectionString = process.env.ZB_TEST_ADMIN_URL;
  if (!connectionString) throw new Error("テストは、リポジトリの一番上で npm test から流してください。");
  const client = new Client({ connectionString });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

const source = readFileSync(expect.getState().testPath!, "utf8");
if (source.includes('"@/lib/db"')) {
  const template = new URL(process.env.DATABASE_URL!).pathname.slice(1);
  const name = `${template}_${randomBytes(6).toString("hex")}`;
  await asAdmin(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  for (const key of URL_KEYS) {
    const url = new URL(process.env[key]!);
    url.pathname = `/${name}`;
    process.env[key] = url.href;
  }
  // 先に登録した afterAll は最後に動く（テストが getPool().end() で接続を閉じたあと）。
  // end() は、切れ終わる前に戻ることがある。WITH (FORCE) で切ると、その接続のエラーでテスト全体が失敗になるので、
  // 付けずに消す（PostgreSQL が、つながっている接続が切れるのを5秒まで待つ。閉じ忘れたテストは、ここで落ちて分かる）
  afterAll(() => asAdmin(`DROP DATABASE ${name}`), 60_000);
} else {
  for (const key of URL_KEYS) delete process.env[key];
}
