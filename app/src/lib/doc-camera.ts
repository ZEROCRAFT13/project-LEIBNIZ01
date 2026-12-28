import "server-only";
import { query, withActor } from "@/lib/db";
import { MAX_DOCUMENT_BYTES, detectFileType } from "@/lib/document-calc";

// 高画質の書類カメラ：PC の合図 → スマホ（撮影用のページ）が撮って送る → PC が受け取る。
// 写真を置くのは受け取るまでの間だけ。書類として残すのは、PC で確かめて保存したとき（lib/documents の intakeFile）。
// userId は、呼ぶ側（app/documents/camera/）がログインから決めたものを渡す。ほかの人の合図や写真には触れない。

const PHONE_ALIVE = "15 seconds"; // この間に聞きに来ていれば、スマホのページは開いている
const KEEP = "5 minutes"; // 受け取られなかった写真を消すまで
const WAIT = "30 seconds"; // これより前の合図では撮らない（あとでページを開いたときに、急に撮らないように）

/** スマホが合図を聞きに来る。撮る合図があれば、その番号を返す */
export async function nextShot(userId: number): Promise<string | null> {
  const [s] = await query<{ id: string | null; fresh: boolean; expired: boolean }>(
    `SELECT (SELECT id FROM core.camera_shots
              WHERE user_id = $1 AND photo IS NULL AND error IS NULL AND created_at > now() - $2::interval) AS id,
            EXISTS (SELECT FROM core.camera_phones WHERE user_id = $1 AND seen_at > now() - interval '5 seconds') AS fresh,
            EXISTS (SELECT FROM core.camera_shots WHERE created_at < now() - $3::interval) AS expired`,
    [userId, WAIT, KEEP],
  );
  // 毎秒聞きに来るので、要るときだけ書く
  if (!s.fresh || s.expired) {
    await withActor({ kind: "user", userId }, async (client) => {
      await client.query(
        `INSERT INTO core.camera_phones (user_id) VALUES ($1) ON CONFLICT (user_id) DO UPDATE SET seen_at = now()`,
        [userId],
      );
      await client.query(`DELETE FROM core.camera_shots WHERE created_at < now() - $1::interval`, [KEEP]);
    });
  }
  return s.id;
}

/** PC が撮る合図を出す。スマホのページが開いていなければ null。前の合図と写真は捨てる */
export async function requestShot(userId: number): Promise<string | null> {
  const [phone] = await query(`SELECT 1 FROM core.camera_phones WHERE user_id = $1 AND seen_at > now() - $2::interval`, [userId, PHONE_ALIVE]);
  if (!phone) return null;
  return withActor({ kind: "user", userId }, async (client) => {
    const r = await client.query<{ id: string }>(
      `INSERT INTO core.camera_shots (user_id) VALUES ($1)
       ON CONFLICT (user_id) DO UPDATE SET id = gen_random_uuid(), created_at = now(), photo = NULL, mime_type = NULL, error = NULL
       RETURNING id`,
      [userId],
    );
    return r.rows[0].id;
  });
}

/** スマホが写真を置く。写真でない・大きすぎる・もう待っていない合図なら false */
export async function putShot(userId: number, id: string, bytes: Uint8Array): Promise<boolean> {
  const mime = detectFileType(bytes)?.mime;
  if (bytes.byteLength > MAX_DOCUMENT_BYTES || (mime !== "image/jpeg" && mime !== "image/png")) return false;
  return settle(userId, id, `photo = $3, mime_type = $4`, [Buffer.from(bytes), mime]);
}

/** スマホが撮れなかったことを知らせる */
export async function failShot(userId: number, id: string): Promise<boolean> {
  return settle(userId, id, `error = $3`, ["スマホで撮れませんでした。スマホの画面を確かめて、もう一度撮ってください。"]);
}

async function settle(userId: number, id: string, set: string, values: unknown[]): Promise<boolean> {
  return withActor({ kind: "user", userId }, async (client) => {
    const r = await client.query(
      `UPDATE core.camera_shots SET ${set} WHERE user_id = $1 AND id = $2 AND photo IS NULL AND error IS NULL`,
      [userId, id, ...values],
    );
    return r.rowCount === 1;
  });
}

export type Shot = { photo: Buffer | null; mimeType: string | null; error: string | null };

/** PC が写真を受け取る。まだ撮れていなければ、どれも null */
export async function getShot(userId: number, id: string): Promise<Shot | null> {
  const [s] = await query<Shot>(
    `SELECT photo, mime_type AS "mimeType", error FROM core.camera_shots WHERE user_id = $1 AND id = $2`,
    [userId, id],
  );
  return s ?? null;
}

/** PC が受け取り終わったら消す */
export async function discardShot(userId: number, id: string): Promise<void> {
  await withActor({ kind: "user", userId }, (client) =>
    client.query(`DELETE FROM core.camera_shots WHERE user_id = $1 AND id = $2`, [userId, id]),
  );
}
