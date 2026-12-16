// 台帳のバックアップの取り込み（テスト用 DB。データはすべて作ったダミー）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { ledgerBackup } from "@/lib/listing/ledger-fixture";
import { getLedgerSummary, getSeriesDetail } from "@/lib/listing/ledger";
import { importLedger } from "@/lib/listing/ledger-import";
import { parseLedgerBackup } from "@/lib/listing/ledger-import-calc";

let owner = 0;
const parse = (b: unknown) => {
  const r = parseLedgerBackup(JSON.stringify(b));
  if (!r.ok) throw new Error(r.message);
  return r.data;
};

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
});
afterAll(async () => {
  await getPool().end();
});

describe("台帳の取り込み", () => {
  it("初めての取り込み：すべて入り、取り込みの記録が残る", async () => {
    const r = await importLedger(owner, "backup.json", parse(ledgerBackup({ seriesName: "ダミーシリーズT" })));
    expect(r.counts).toMatchObject({ series: 1, children: 3, parts: 9, categories: 9, removed: 0 });
    const [st] = await query<{ fee_rate: number; round_ending: number; cost_lines: unknown[]; brand: string }>(`SELECT fee_rate, round_ending, cost_lines, brand FROM core.listing_settings`);
    expect(st).toMatchObject({ fee_rate: 8, round_ending: 800, brand: "DUMMY PC" });
    expect(st.cost_lines).toHaveLength(2);
    const sum = await getLedgerSummary();
    const s = sum.series.find((x) => x.name === "ダミーシリーズT")!;
    expect(s).toMatchObject({ children: 3, enabled: 2, live: 1, priced: 2, linked: 0, axes: ["ケース", "グラボ", "CPU", "メモリ", "SSD"] });
    const d = (await getSeriesDetail(s.id))!;
    expect(d.fixed.map((f) => `${f.slotKey}:${f.part}:${f.qty}`)).toEqual(["mb:B550:1", "os:Windows 11 Home:1", "fan:120mm ファン:3", "fan~2:120mm ファン:1"]);
    const k1 = d.children.find((c) => c.sku === "DMT-K1")!;
    const ram = d.axes.find((a) => a.name === "メモリ")!;
    expect(k1.parts[ram.id]).toEqual({ name: "DDR4 16GB", qty: 2, estCost: 6500 });
    const [imp] = await query<{ file_name: string; n: number }>(`SELECT file_name, jsonb_array_length(notes) AS n FROM core.listing_imports ORDER BY id DESC LIMIT 1`);
    expect(imp.file_name).toBe("backup.json");
    expect(imp.n).toBeGreaterThan(0);
  });

  it("取り込み直し：同じキーは上書き。なくなった子は消し、機種を作った子は残して「出品しない」", async () => {
    // k2 に機種があることにする
    const [{ id: skuId }] = await query<{ id: number }>(`INSERT INTO core.skus (code, name) VALUES ('DUMMY-LEDGER-K2', 'テスト') RETURNING id::int AS id`);
    await query(`UPDATE core.listing_children SET sku_id = $1 WHERE key = 'tk2'`, [skuId]);
    const r = await importLedger(owner, "backup2.json", parse(ledgerBackup({ seriesName: "ダミーシリーズ改", extraChild: true, dropChild: "k1" })));
    expect(r.counts).toMatchObject({ children: 3, removed: 1 }); // k1（機種なし）は消える
    const r2 = await importLedger(owner, "backup3.json", parse(ledgerBackup({ seriesName: "ダミーシリーズ改", dropChild: "k2" })));
    expect(r2.counts).toMatchObject({ kept: 1 });
    expect(r2.notes.join()).toMatch(/消さずに「出品しない」/);
    const rows = await query<{ key: string; enabled: boolean; sku_id: number | null; n: number }>(
      `SELECT c.key, c.enabled, c.sku_id::int AS sku_id, (SELECT count(*)::int FROM core.listing_child_parts x WHERE x.child_id = c.id) AS n
         FROM core.listing_children c JOIN core.listing_series s ON s.id = c.series_id WHERE s.key = 'ts1' ORDER BY c.key`,
    );
    // k4 は backup3 にないので消え、k1 は戻り、k2 は機種があるので残る（値もそのまま）
    expect(rows).toEqual([
      { key: "tk1", enabled: true, sku_id: null, n: 5 },
      { key: "tk2", enabled: false, sku_id: skuId, n: 5 },
      { key: "tk3", enabled: false, sku_id: null, n: 5 },
    ]);
    const [s] = await query<{ name: string }>(`SELECT name FROM core.listing_series WHERE key = 'ts1'`);
    expect(s.name).toBe("ダミーシリーズ改");
  });

  it("バックアップにない部品：使われていなければ消し、使われていれば「使わない」", async () => {
    const b = ledgerBackup({ prefix: "u", seriesName: "別のシリーズ" });
    await importLedger(owner, "u.json", parse(b));
    // ブラックを使わないシリーズにして、RTX 5060 をパーツから消す
    const b2 = ledgerBackup({ prefix: "u", seriesName: "別のシリーズ" });
    b2.parts = b2.parts.filter((p) => p.id !== "ug60");
    for (const c of b2.series[0].children) if (c.sel.uaG === "ug60") c.sel.uaG = "ug70";
    await importLedger(owner, "u2.json", parse(b2));
    const left = await query<{ key: string }>(`SELECT key FROM core.listing_parts WHERE key = 'ug60'`);
    expect(left).toEqual([]);
    // 使われている部品（B550）を消すと「使わない」で残る。ただし今回は t シリーズのパーツ一覧にない部品が対象になる
    const tParts = await query<{ key: string; active: boolean }>(`SELECT key, active FROM core.listing_parts WHERE key LIKE 't%' ORDER BY key`);
    expect(tParts.every((p) => !p.active)).toBe(true);
  });
});
