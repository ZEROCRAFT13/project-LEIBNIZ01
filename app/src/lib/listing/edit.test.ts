// 出品台帳をアプリで直す（テスト用 DB。データはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import {
  addAxis, addChildren, addPart, addRule, createSeries, deleteAxis, deleteChildren, deleteRule, getEditData, importNeedsConfirm, renameAxis,
  setChildAdj, setChildPart, setChildrenEnabled, setChildSku, setFixed, updatePart, updateSeries,
} from "@/lib/listing/edit";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";
import { getSeriesPricing } from "@/lib/listing/pricing";

let owner = 0;
let seriesId = 0;
const parse = (b: unknown) => {
  const r = parseLedgerBackup(JSON.stringify(b));
  if (!r.ok) throw new Error(r.message);
  return r.data;
};
const childId = async (key: string) => (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_children WHERE key = $1`, [key]))[0].id;
const partId = async (key: string) => (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE key = $1`, [key]))[0].id;
const axisId = async (key: string) => (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_axes WHERE series_id = $1 AND key = $2`, [seriesId, key]))[0].id;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  await importLedger(owner, "e.json", parse(ledgerBackup({ prefix: "e", extraChild: true, seriesName: "ダミーE" })));
  seriesId = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_series WHERE key = 'es1'`))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("子の構成を表の中で直す", () => {
  it("出品する／しない（まとめて）・SKU（ほかと同じは不可・空で型に戻す）・原価の調整", async () => {
    const [k1, k2, k4] = [await childId("ek1"), await childId("ek2"), await childId("ek4")];
    expect(await setChildrenEnabled(owner, seriesId, [k2, k4], false)).toMatchObject({ ok: true, message: "2 件を「出品しない」にしました。" });
    expect(await setChildrenEnabled(owner, seriesId, [k2, k4], true)).toMatchObject({ ok: true });
    expect(await setChildSku(owner, k2, "DME-K1")).toMatchObject({ ok: false, message: expect.stringContaining("ほかの構成") });
    expect(await setChildSku(owner, k2, "全角")).toMatchObject({ ok: false });
    expect(await setChildSku(owner, k2, "DME-NEW-K2")).toMatchObject({ ok: true });
    expect(await query(`SELECT sku, sku_auto FROM core.listing_children WHERE id = $1`, [k2])).toEqual([{ sku: "DME-NEW-K2", sku_auto: false }]);
    expect(await setChildSku(owner, k2, "")).toMatchObject({ ok: true });
    expect(await setChildAdj(owner, k1, "-1,500")).toMatchObject({ ok: true });
    const p = await getSeriesPricing(seriesId);
    expect(p!.children.find((c) => c.id === k1)!.adj).toBe(-1500);
    expect(await setChildAdj(owner, k1, "x")).toMatchObject({ ok: false });
  });

  it("部品を変える：種類のちがう部品・同じ組み合わせは不可", async () => {
    const [k1, k4] = [await childId("ek1"), await childId("ek4")];
    const aG = await axisId("eaG");
    expect(await setChildPart(owner, k4, aG, await partId("ec57"))).toMatchObject({ ok: false, message: expect.stringContaining("種類") });
    // k1 と k4 は同じ RTX 5060 の組み合わせ（ダミーの台帳のまま）。k4 を 5070 にすると、k2 と同じになる
    expect(await setChildPart(owner, k4, aG, await partId("eg70"))).toMatchObject({ ok: false, message: "同じ組み合わせの構成がもうあります。" });
    const d = await getEditData(seriesId);
    expect(d!.sel[k1][aG].partId).toBe(await partId("eg60"));
  });

  it("組み合わせをまとめて作る：今ある組み合わせ・ルールで作らないものは飛ばす。消すと、登録済みは「出品しない」で残す", async () => {
    const d = (await getEditData(seriesId))!;
    const pick = (cat: string) => (d.partsByCat[cat] ?? []).map((p) => p.id);
    const picks = d.axes.map((a) => ({ axisId: a.id, partIds: a.categoryKey === "gpu" ? pick("gpu") : [d.sel[Object.keys(d.sel).map(Number)[0]][a.id].partId] }));
    const r = await addChildren(owner, seriesId, picks);
    // GPU は 5060・5070。どちらの組み合わせももうあるので、作るものはない
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("作る構成はありません") });
    // メモリをちがう部品にすると作れる
    const nr = await addPart(owner, "ram", "DDR4 32GB（テスト）", "12000");
    expect(nr.ok).toBe(true);
    const r32 = (await query<{ id: number }>(`SELECT id::int AS id FROM core.listing_parts WHERE name = 'DDR4 32GB(テスト)'`))[0].id;
    const aR = await axisId("eaR");
    const r2 = await addChildren(owner, seriesId, picks.map((p) => (p.axisId === aR ? { axisId: aR, partIds: [r32] } : p)));
    expect(r2).toMatchObject({ ok: true, message: expect.stringContaining("2 件の構成を作りました") });
    const made = await query<{ id: number }>(`SELECT ch.id::int AS id FROM core.listing_children ch JOIN core.listing_child_parts x ON x.child_id = ch.id WHERE x.listing_part_id = $1`, [r32]);
    expect(made).toHaveLength(2);
    const k1 = await childId("ek1");
    const del = await deleteChildren(owner, seriesId, [...made.map((m) => m.id), k1]);
    expect(del).toMatchObject({ ok: true, message: expect.stringContaining("2 件を消しました") });
    expect(await query(`SELECT enabled FROM core.listing_children WHERE id = $1`, [k1])).toEqual([{ enabled: false }]); // 登録済みは残す
    await setChildrenEnabled(owner, seriesId, [k1], true);
  });
});

describe("パーツ原価・シリーズの設定", () => {
  it("部品：名前・コード・単価・使う／使わない。同じ名前は足せない", async () => {
    const os = await partId("eos");
    expect(await updatePart(owner, os, { estCost: "14,500" })).toMatchObject({ ok: true });
    expect(await updatePart(owner, os, { code: "W 11" })).toMatchObject({ ok: false });
    expect(await updatePart(owner, os, { name: "" })).toMatchObject({ ok: false });
    expect(await query(`SELECT est_cost::int AS c FROM core.listing_parts WHERE id = $1`, [os])).toEqual([{ c: 14500 }]);
    expect(await addPart(owner, "ram", "DDR4 32GB（テスト）", "")).toMatchObject({ ok: false, message: expect.stringContaining("もうあります") });
    expect(await addPart(owner, "nope", "x", "")).toMatchObject({ ok: false });
  });

  it("新しいシリーズ：基本の設定・項目（子があるあいだは足せない）・固定の部品・ルール", async () => {
    const c = await createSeries(owner, "テスト 新シリーズ");
    expect(c.ok).toBe(true);
    const id = c.id!;
    expect(await updateSeries(owner, id, { code: "TNEW", extraCost: "3000", skuTpl: "{シリーズコード}-{GPU}" })).toMatchObject({ ok: true });
    expect(await updateSeries(owner, id, { code: "全角" })).toMatchObject({ ok: false });
    expect(await addAxis(owner, id, "グラボ", "gpu")).toMatchObject({ ok: true });
    expect(await addAxis(owner, id, "グラボ2", "gpu")).toMatchObject({ ok: false });
    expect(await addAxis(owner, id, "CPU", "cpu")).toMatchObject({ ok: true });
    const d = (await getEditData(id))!;
    expect(d.axes.map((a) => a.name)).toEqual(["グラボ", "CPU"]);
    expect(d.slots.some((s) => s.categoryKey === "gpu")).toBe(false);
    const caseSlot = d.slots.find((s) => s.categoryKey === "case")!;
    expect(await setFixed(owner, id, caseSlot.key, await partId("ebk"), 1)).toMatchObject({ ok: true });
    expect(await setFixed(owner, id, caseSlot.key, await partId("eg60"), 1)).toMatchObject({ ok: false });
    const aG = d.axes.find((a) => a.name === "グラボ")!;
    expect(await addRule(owner, id, { type: "exclude", conds: [{ axis: aG.key, parts: ["eg70"] }] })).toMatchObject({ ok: true });
    const r = await addChildren(owner, id, d.axes.map((a) => ({ axisId: a.id, partIds: (d.partsByCat[a.categoryKey] ?? []).filter((p) => p.key.startsWith("e")).map((p) => p.id) })));
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("ルールで作らない") });
    expect(await addAxis(owner, id, "SSD", "ssd")).toMatchObject({ ok: false, message: expect.stringContaining("子の構成がある") });
    expect(await deleteAxis(owner, id, aG.id)).toMatchObject({ ok: false });
    expect(await renameAxis(owner, id, aG.id, "GPU")).toMatchObject({ ok: true });
    const key = (await getEditData(id))!.rules[0].key;
    expect(await deleteRule(owner, id, key)).toMatchObject({ ok: true });
    expect((await getEditData(id))!.rules).toEqual([]);
  });

  it("アプリで直したあとの取り込み直しは、確かめてから", async () => {
    expect(await importNeedsConfirm()).toBe(true);
    await importLedger(owner, "e.json", parse(ledgerBackup({ prefix: "e", extraChild: true, seriesName: "ダミーE" })));
    expect(await importNeedsConfirm()).toBe(false);
  });
});
