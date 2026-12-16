// 商品画像の文言を保存して、作る画像に入ることを確かめる（テスト用 DB。データはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { getPartImage, getSeriesImages, getSharedImageGen, savePartImage, saveSeriesImageGen, saveSharedImageGen, setGenDefaults } from "@/lib/listing/images";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";

let owner = 0;
let seriesId = 0;
const partId = async (key: string) => (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE key = $1`, [key]))[0].id;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const r = parseLedgerBackup(JSON.stringify(ledgerBackup({ prefix: "g", seriesName: "ダミーG" })));
  if (!r.ok) throw new Error(r.message);
  await importLedger(owner, "g.json", r.data);
  seriesId = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_series WHERE name = 'ダミーG'`))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("商品画像の文言", () => {
  it("シリーズの見出し・表の行を直すと、作る画像の中身と名前が変わる。ほかのキーは残る", async () => {
    expect((await setGenDefaults(owner, seriesId)).ok).toBe(true);
    const before = (await getSeriesImages(seriesId))!;
    const heroName = before.items.find((i) => i.kind === "hero")?.name;
    await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.listing_series SET image_gen = image_gen || '{"extra": "台帳の値"}' WHERE id = $1`, [seriesId]));
    const gen = { ...before.gen, heroLines: "新しい\n見出し", heroRows: [{ k: "GPU", v: "{グラボ}" }], slots: { ...before.gen.slots, cpu: "" } };
    expect(await saveSeriesImageGen(owner, seriesId, gen)).toEqual({ ok: true, message: "画像の文言を保存しました。" });
    const after = (await getSeriesImages(seriesId))!;
    expect(after.gen.heroLines).toBe("新しい\n見出し");
    expect(after.gen.slots.cpu).toBe("");
    const lacks = after.lacks.filter((l) => l.kind === "hero").map((l) => l.need);
    expect(lacks).toContain("ケースの写真");
    expect(after.lacks.some((l) => l.kind === "cpu")).toBe(false); // CPU 紹介は作らない
    const [row] = await query<{ extra: string }>(`SELECT image_gen->>'extra' AS extra FROM core.listing_series WHERE id = $1`, [seriesId]);
    expect(row.extra).toBe("台帳の値");
    expect(heroName).toBeUndefined(); // 写真がないうちは作れない（名前もない）
  });

  it("入力がおかしければ保存しない", async () => {
    const cur = (await getSeriesImages(seriesId))!.gen;
    expect((await saveSeriesImageGen(owner, seriesId, { ...cur, slots: { ...cur.slots, gpu: "PT01" } })).ok).toBe(false);
    expect((await saveSeriesImageGen(owner, 999999999, cur)).message).toBe("そのシリーズはありません。");
    expect((await getSeriesImages(seriesId))!.gen.slots.gpu).toBe("PT03");
  });

  it("部品の文言は写真を残して重ねる。種類の違う欄は入らない", async () => {
    const gpu = await partId("gg70");
    await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.listing_parts SET image = '{"photo": "builtin:gpu"}' WHERE id = $1`, [gpu]));
    expect((await savePartImage(owner, gpu, { brand: "", name: "RTX 5070", suffix: "搭載", fps: ["144", "", ""], size: 1000 })).ok).toBe(true);
    const [p] = await query<{ image: Record<string, unknown> }>(`SELECT image FROM core.listing_parts WHERE id = $1`, [gpu]);
    expect(p.image).toEqual({ photo: "builtin:gpu", brand: "", name: "RTX 5070", suffix: "搭載", fps: [144, "", ""] });
    expect((await savePartImage(owner, gpu, { fps: ["2000"] })).ok).toBe(false);
    expect((await savePartImage(owner, await partId("gs1"), {})).message).toBe("この部品には画像の文言がありません。");
    expect((await getPartImage(gpu))!.input).toEqual({ kind: "gpu", brand: "", name: "RTX 5070", suffix: "搭載", fps: [144, "", ""] });
  });

  it("共通の文言はロゴを残して保存し、グラボ紹介の fps の行になる", async () => {
    await withActor({ kind: "system" }, (c) => c.query(`UPDATE core.listing_settings SET image_shared = image_shared || '{"logo": {"light": "none"}}' WHERE id = 1`));
    expect((await saveSharedImageGen(owner, { games: [{ game: "ゲームA", cond: "フルHD" }, { game: "ゲームB", cond: "" }], gpuNotes: "※ダミーの注記", cpuSpecs: ["コア数", "", "", ""] })).ok).toBe(true);
    const sh = await getSharedImageGen();
    expect(sh.games.map((g) => g.game)).toEqual(["ゲームA", "ゲームB", ""]);
    const [s] = await query<{ light: string }>(`SELECT image_shared->'logo'->>'light' AS light FROM core.listing_settings WHERE id = 1`);
    expect(s.light).toBe("none");
    const imgs = (await getSeriesImages(seriesId))!;
    // グラボの写真は既定（builtin:gpu）でよいので、RTX 5070 の構成のグラボ紹介は作れる。fps のあるゲームだけ載る
    const gpuItem = imgs.items.find((i) => i.kind === "gpu" && i.who === "RTX 5070")!;
    expect(gpuItem.data.games).toEqual([{ game: "ゲームA", cond: "フルHD", fps: 144 }]);
    expect(gpuItem.warn).toContain("fps が未入力のゲームがある（そのゲームは載りません）");
  });
});
