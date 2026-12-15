// 個人情報の窓口の接続（zb_pii）。作ったダミーの値だけを使う
import { afterAll, describe, expect, it } from "vitest";
import { getPool } from "@/lib/db";
import { decryptPii, encryptPii, hashPii } from "@/lib/pii/crypto";
import { endPiiPool, piiKeys, piiQuery, piiReady, withPiiActor } from "@/lib/pii/db";

afterAll(async () => {
  await endPiiPool();
  await getPool().end();
});

describe("個人情報の窓口", () => {
  it("テストでは接続先と鍵がそろっている", () => {
    expect(piiReady()).toBe(true);
  });

  it("zb_pii で入り、会話・件名・本文を暗号化して入れて、読み戻せる", async () => {
    const keys = piiKeys();
    const id = await withPiiActor({ kind: "system" }, async (c) => {
      const conv = (await c.query<{ id: number }>(
        `INSERT INTO core.conversations (channel, mailbox, external_thread_id) VALUES ('gmail', 'info@', 'pii-db-test') RETURNING id`,
      )).rows[0].id;
      await c.query(
        `INSERT INTO pii.conversation_headers (conversation_id, subject_enc, counterpart_enc, counterpart_hash) VALUES ($1, $2, $3, $4)`,
        [conv, encryptPii(keys, "ダミーの件名"), encryptPii(keys, "テスト 花子 <hanako@example.jp>"), hashPii(keys, "hanako@example.jp")],
      );
      return conv;
    });
    const [who] = await piiQuery<{ u: string }>("SELECT current_user AS u");
    expect(who.u).toBe("zb_pii");
    const [row] = await piiQuery<{ subject_enc: Buffer }>(
      "SELECT subject_enc FROM pii.conversation_headers WHERE counterpart_hash = $1 AND conversation_id = $2",
      [hashPii(keys, "Hanako@Example.jp"), id],
    );
    expect(decryptPii(keys, row.subject_enc)).toBe("ダミーの件名");
  });

  it("アプリ本体の接続（zb_app）からは読めない", async () => {
    await expect(getPool().query("SELECT * FROM pii.conversation_headers")).rejects.toThrow(/permission denied/);
  });

  it("途中で失敗したら全部取り消す", async () => {
    await expect(withPiiActor({ kind: "system" }, async (c) => {
      await c.query(`INSERT INTO core.conversations (channel, external_thread_id) VALUES ('gmail', 'pii-db-rollback')`);
      throw new Error("わざと失敗");
    })).rejects.toThrow("わざと失敗");
    expect(await piiQuery("SELECT 1 FROM core.conversations WHERE external_thread_id = 'pii-db-rollback'")).toEqual([]);
  });
});
