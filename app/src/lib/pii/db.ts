import "server-only";
import { Pool, type PoolClient } from "pg";
import type { Actor } from "@/lib/db";
import { piiKeysFromEnv, type PiiKeys } from "@/lib/pii/crypto";

// 個人情報の窓口の接続（CLAUDE.md ルール2）。pii を読み書きするのは、このファイルを使う lib/pii/ の中だけ。
// DB の利用者は zb_pii（接続先は DATABASE_URL_PII。本番は Secret Manager の database-url-pii）。
// アプリ本体の接続（lib/db.ts、zb_app）からは pii を読めない。ほかの場所から pii を読んでいないかは、
// lib/pii/boundary.test.ts が確かめる。

const globalForPii = globalThis as unknown as { zbPiiPool?: Pool };

/** 個人情報の窓口が使えるか（接続先と鍵がそろっているか）。そろっていなければ、受信箱などは動かさない */
export function piiReady(): boolean {
  return Boolean(process.env.DATABASE_URL_PII) && piiKeysFromEnv() !== null;
}

export function piiKeys(): PiiKeys {
  const k = piiKeysFromEnv();
  if (!k) throw new Error("個人情報の暗号の鍵（PII_ENC_KEY・PII_HASH_KEY）がありません。");
  return k;
}

function getPiiPool(): Pool {
  if (!globalForPii.zbPiiPool) {
    if (!process.env.DATABASE_URL_PII) throw new Error("個人情報の窓口の接続先（DATABASE_URL_PII）がありません。");
    globalForPii.zbPiiPool = new Pool({ connectionString: process.env.DATABASE_URL_PII, max: 3 });
  }
  return globalForPii.zbPiiPool;
}

/** 読み取り（個人情報の窓口） */
export async function piiQuery<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await getPiiPool().query(sql, params)).rows as T[];
}

/** 書き込み（個人情報の窓口）。トランザクションの先頭で実行者を設定する（ルール7）。監査ログには pii の値は残らない */
export async function withPiiActor<T>(actor: Actor, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPiiPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.actor_kind', $1, true)", [actor.kind]);
    await client.query("SELECT set_config('app.actor_user_id', $1, true)", [actor.kind === "user" ? String(actor.userId) : ""]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** テストの終わりに閉じる */
export async function endPiiPool(): Promise<void> {
  await globalForPii.zbPiiPool?.end();
  globalForPii.zbPiiPool = undefined;
}
