// 高画質の書類カメラの受け渡し（DB の写しを使う）
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { fakeJpeg } from "@/test/make-pdf";
import { discardShot, failShot, getShot, nextShot, putShot, requestShot } from "./doc-camera";

let owner: number;
let other: number;
const jpeg = new Uint8Array(fakeJpeg(96));

beforeAll(async () => {
  const users = await query<{ id: number }>("SELECT id FROM core.users ORDER BY (email = 'owner@zerobit.example') DESC NULLS LAST, id LIMIT 2");
  [owner, other] = users.map((u) => u.id);
});
beforeEach(async () => {
  await query("DELETE FROM core.camera_shots");
  await query("UPDATE core.camera_phones SET seen_at = now() - interval '1 hour'");
});
afterAll(() => getPool().end());

/** スマホのページが開いている状態で、PC が合図を出す */
async function ask(): Promise<string> {
  await nextShot(owner);
  const id = await requestShot(owner);
  if (!id) throw new Error("合図を出せない");
  return id;
}

it("スマホのページが開いていなければ、合図を出せない", async () => {
  expect(await requestShot(owner)).toBeNull();
  await nextShot(other); // ほかの人のスマホは使わない
  expect(await requestShot(owner)).toBeNull();
});

it("合図 → 撮る → 受け取る → 消える", async () => {
  const id = await ask();
  expect(await getShot(owner, id)).toEqual({ photo: null, mimeType: null, error: null });
  expect(await nextShot(owner)).toBe(id);
  expect(await putShot(owner, id, jpeg)).toBe(true);
  expect(await nextShot(owner)).toBeNull(); // 同じ合図で二度撮らない
  expect(await putShot(owner, id, jpeg)).toBe(false);
  expect(await getShot(owner, id)).toEqual({ photo: Buffer.from(jpeg), mimeType: "image/jpeg", error: null });
  await discardShot(owner, id);
  expect(await getShot(owner, id)).toBeNull();
});

it("ほかの人は、合図も写真も見られず、写真を置くことも消すこともできない", async () => {
  const id = await ask();
  expect(await nextShot(other)).toBeNull();
  expect(await putShot(other, id, jpeg)).toBe(false);
  await putShot(owner, id, jpeg);
  expect(await getShot(other, id)).toBeNull();
  await discardShot(other, id);
  expect((await getShot(owner, id))?.photo).not.toBeNull();
});

it("新しい合図を出すと、前の合図は使えない", async () => {
  const first = await ask();
  const second = await ask();
  expect(await putShot(owner, first, jpeg)).toBe(false);
  expect(await nextShot(owner)).toBe(second);
});

it("写真でないものは受け取らず、撮れなかったことは PC に伝わる", async () => {
  const id = await ask();
  expect(await putShot(owner, id, new TextEncoder().encode("<html>"))).toBe(false);
  expect(await failShot(owner, id)).toBe(true);
  expect((await getShot(owner, id))?.error).toContain("撮れませんでした");
});

it("古い合図では撮らず、受け取られない写真は5分で消える", async () => {
  const id = await ask();
  await query("UPDATE core.camera_shots SET created_at = now() - interval '31 seconds'");
  expect(await nextShot(owner)).toBeNull();
  await putShot(owner, id, jpeg);
  await query("UPDATE core.camera_shots SET created_at = now() - interval '6 minutes'");
  await nextShot(owner);
  expect(await getShot(owner, id)).toBeNull();
});
