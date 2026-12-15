// 個人情報の暗号化（AES-256-GCM）と、検索用のハッシュ（HMAC-SHA256）。DB は使わない。
//   ・鍵は環境変数 PII_ENC_KEY・PII_HASH_KEY（32バイトを base64。本番は Secret Manager の pii-enc-key・pii-hash-key）
//   ・暗号文の形：1バイトの版（1）＋ 12バイトの IV ＋ 16バイトのタグ ＋ 本文。DB には bytea で入れる
//   ・ハッシュは、正規化した値（NFKC・前後の空白を取る・小文字）にかける。同じアドレスなら同じ値になる
//   ・鍵がないときは何もしないで止める（平文で保存しない）
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";

const VERSION = 1;

export type PiiKeys = { enc: Buffer; hash: Buffer };

export function piiKeysFromEnv(env: Record<string, string | undefined> = process.env): PiiKeys | null {
  const enc = Buffer.from(env.PII_ENC_KEY?.trim() ?? "", "base64");
  const hash = Buffer.from(env.PII_HASH_KEY?.trim() ?? "", "base64");
  if (enc.length !== 32 || hash.length !== 32 || enc.equals(hash)) return null;
  return { enc, hash };
}

export function encryptPii(keys: PiiKeys, plain: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keys.enc, iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), body]);
}

/** 復号する。鍵がちがう・書き換えられた・形がちがうときは null（中身はエラーの文にも出さない） */
export function decryptPii(keys: PiiKeys, data: Buffer | null | undefined): string | null {
  if (!data || data.length < 29 || data[0] !== VERSION) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", keys.enc, data.subarray(1, 13));
    d.setAuthTag(data.subarray(13, 29));
    return Buffer.concat([d.update(data.subarray(29)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** 検索用のハッシュ（メールアドレス・電話番号・LINE の ID など） */
export function hashPii(keys: PiiKeys, value: string): Buffer {
  return createHmac("sha256", keys.hash).update(value.normalize("NFKC").trim().toLowerCase(), "utf8").digest();
}
