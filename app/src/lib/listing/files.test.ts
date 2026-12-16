// 出品台帳の商品画像と素材の保存・公開の窓口（テスト用 DB とこの PC のフォルダ。画像は作ったダミー）
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET } from "@/app/listing-images/[name]/route";
import { getPool, query } from "@/lib/db";
import { publicImageUrl, readListingFile, saveListingFile, sniffImage } from "@/lib/listing/files";

let owner = 0;
// 小さな JPEG・PNG（先頭の印だけ本物。中身はダミー）
const jpeg = (seed: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, seed, 1, 2, 3, 4, 5]);
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);

beforeAll(async () => {
  process.env.ZB_STORAGE_DIR = await mkdtemp(join(tmpdir(), "zb-listing-files-"));
  delete process.env.ZB_STORAGE_BUCKET;
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});
const get = (name: string) => GET(new Request(`http://x/listing-images/${name}`), { params: Promise.resolve({ name }) } as never);

describe("商品画像と素材", () => {
  it("中身で画像の種類を決める", () => {
    expect(sniffImage(jpeg(1))).toBe("image/jpeg");
    expect(sniffImage(png)).toBe("image/png");
    expect(sniffImage(new TextEncoder().encode("%PDF-1.7"))).toBeNull();
  });

  it("素材は中身から名前を決め、同じ写真は1つ", async () => {
    const a = await saveListingFile(owner, { purpose: "material", kind: "photo", label: "ケース.png", bytes: png });
    const b = await saveListingFile(owner, { purpose: "material", kind: "photo", label: "同じ.png", bytes: png });
    expect(a).toMatchObject({ ok: true });
    expect(b).toEqual(a);
    expect(a.ok && a.name).toMatch(/^m-[0-9a-f]{16}\.png$/);
  });

  it("作った画像は名前の形を確かめる。画像でないものは止める", async () => {
    expect(await saveListingFile(owner, { purpose: "product", kind: "hero", name: "hero_DM-1_ab12.jpg", bytes: jpeg(1) })).toEqual({ ok: true, name: "hero_DM-1_ab12.jpg" });
    expect(await saveListingFile(owner, { purpose: "product", kind: "hero", name: "main_DM-1_ab12.jpg", bytes: jpeg(1) })).toMatchObject({ ok: false });
    expect(await saveListingFile(owner, { purpose: "product", kind: "hero", name: "hero_DM-1_ab12.jpg", bytes: png })).toMatchObject({ ok: false });
    expect(await saveListingFile(owner, { purpose: "product", kind: "manual", name: "../x.jpg", bytes: jpeg(2) })).toMatchObject({ ok: false });
    expect(await saveListingFile(owner, { purpose: "product", kind: "manual", name: "case.jpg", bytes: new TextEncoder().encode("%PDF") })).toMatchObject({ ok: false });
    // 手で作った画像は、同じ名前なら置き換える
    await saveListingFile(owner, { purpose: "product", kind: "manual", name: "ex-black_main.jpg", bytes: jpeg(3) });
    await saveListingFile(owner, { purpose: "product", kind: "manual", name: "ex-black_main.jpg", bytes: jpeg(4) });
    expect((await readListingFile("ex-black_main.jpg"))!.bytes[4]).toBe(4);
  });

  it("公開の窓口は商品画像だけを返す（素材は返さない）", async () => {
    const ok = await get("hero_DM-1_ab12.jpg");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("image/jpeg");
    expect(new Uint8Array(await ok.arrayBuffer())[0]).toBe(0xff);
    const [m] = await query<{ name: string }>(`SELECT name FROM core.listing_files WHERE purpose = 'material' LIMIT 1`);
    expect((await get(m.name)).status).toBe(404);
    expect((await get("nothing.jpg")).status).toBe(404);
    expect((await get("..%2Fetc.jpg")).status).toBe(404);
    expect(publicImageUrl("hero_DM-1_ab12.jpg")).toMatch(/\/listing-images\/hero_DM-1_ab12\.jpg$/);
  });
});
