// 個人情報の暗号化とハッシュ（作ったダミーの値）
import { describe, expect, it } from "vitest";
import { decryptPii, encryptPii, hashPii, piiKeysFromEnv } from "@/lib/pii/crypto";

const env = { PII_ENC_KEY: Buffer.alloc(32, 1).toString("base64"), PII_HASH_KEY: Buffer.alloc(32, 2).toString("base64") };
const keys = piiKeysFromEnv(env)!;

describe("個人情報の暗号化", () => {
  it("鍵が32バイトでない・同じ鍵を2つに使っているときは使わない", () => {
    expect(piiKeysFromEnv({})).toBeNull();
    expect(piiKeysFromEnv({ PII_ENC_KEY: Buffer.alloc(16).toString("base64"), PII_HASH_KEY: env.PII_HASH_KEY })).toBeNull();
    expect(piiKeysFromEnv({ PII_ENC_KEY: env.PII_ENC_KEY, PII_HASH_KEY: env.PII_ENC_KEY })).toBeNull();
  });

  it("暗号にして戻せる。同じ文でも毎回ちがう暗号文。本文はそのまま入っていない", () => {
    const a = encryptPii(keys, "テスト 太郎 様 test@example.jp");
    const b = encryptPii(keys, "テスト 太郎 様 test@example.jp");
    expect(a.equals(b)).toBe(false);
    expect(a.toString("utf8")).not.toContain("test@example.jp");
    expect(decryptPii(keys, a)).toBe("テスト 太郎 様 test@example.jp");
  });

  it("鍵がちがう・1バイトでも書き換えた・形がちがうときは null", () => {
    const a = encryptPii(keys, "ダミー");
    const other = piiKeysFromEnv({ PII_ENC_KEY: Buffer.alloc(32, 9).toString("base64"), PII_HASH_KEY: env.PII_HASH_KEY })!;
    expect(decryptPii(other, a)).toBeNull();
    const broken = Buffer.from(a);
    broken[broken.length - 1] ^= 1;
    expect(decryptPii(keys, broken)).toBeNull();
    expect(decryptPii(keys, Buffer.from("plain"))).toBeNull();
    expect(decryptPii(keys, null)).toBeNull();
  });

  it("ハッシュは正規化してからかける（大文字・全角・前後の空白は同じ扱い）。鍵がちがえば別の値", () => {
    expect(hashPii(keys, " Test@Example.JP ").equals(hashPii(keys, "test@example.jp"))).toBe(true);
    expect(hashPii(keys, "ｔｅｓｔ@example.jp").equals(hashPii(keys, "test@example.jp"))).toBe(true);
    const other = piiKeysFromEnv({ PII_ENC_KEY: env.PII_ENC_KEY, PII_HASH_KEY: Buffer.alloc(32, 7).toString("base64") })!;
    expect(hashPii(other, "test@example.jp").equals(hashPii(keys, "test@example.jp"))).toBe(false);
  });
});
