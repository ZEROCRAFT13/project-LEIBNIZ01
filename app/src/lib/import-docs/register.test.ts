// 輸入の書類からの登録（テスト用 DB。作り物の書類）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { guessImportCategory, previewImport, registerImport, type Input } from "@/lib/import-docs/register";
import { agentBalances, confirmImportCost, getImportPlan } from "@/lib/imports";
import { getPurchase } from "@/lib/purchasing";
import { importFiles } from "@/test/import-docs-fixtures";

const TODAY = "2026-02-01";
let owner: number;
let files: Awaited<ReturnType<typeof importFiles>>;
const register = (input: Input) => registerImport(owner, files, input, TODAY);

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  files = await importFiles();
});
afterAll(async () => {
  await getPool().end();
});

it("商品名から部品の種類の見当を付ける", () => {
  expect(["测试机箱 360水冷", "跨境 机箱风扇 散热", "VK 水冷CPU散热器 连体风扇", "台式电脑电源", "鼠标垫"].map(guessImportCategory)).toEqual(["case", "fan", "cooler", "psu", "other"]);
});

describe("書類から登録", () => {
  let seenTotal: number;

  it("読むだけでは何も登録しない。確かめていない・見た額とちがうときも登録しない", async () => {
    const v = await previewImport(files, {}, TODAY);
    expect(v.errors).toEqual([]);
    expect(v).toMatchObject({ agents: [], supplierId: null, needsCheck: true, total: 12136 + 4715 });
    expect(v.items.map((i) => [i.itemId, i.known, i.category, i.volumeL])).toEqual([["9-1", false, "case", "60"], ["9-2", false, "fan", "3"], ["9-4", false, "other", "0.6"], ["9-5", false, "other", ""], ["9-6", false, "other", ""]]);
    seenTotal = v.total;
    expect(await register({ seenTotal, checked: false })).toMatchObject({ ok: false, message: expect.stringContaining("要確認") });
    expect(await register({ seenTotal: seenTotal - 1, checked: true })).toMatchObject({ ok: false, message: expect.stringContaining("合計が変わりました") });
    expect(await register({ seenTotal, checked: true, items: { "9-5": { partModelId: null, name: "ポーチ", category: "other", volumeL: "大" } } })).toMatchObject({ ok: false });
    expect(await query(`SELECT 1 FROM core.suppliers WHERE kind = 'import_agent'`)).toEqual([]);
  });

  it("仕入先・部品・前払い・便ごとの買い付けと諸費用をまとめて作る。原価は確定しない", async () => {
    const r = await register({ seenTotal, checked: true, items: { "9-1": { partModelId: null, name: "テストケース 黒", category: "case", volumeL: "60" } } });
    expect(r).toMatchObject({ ok: true, message: expect.stringContaining("買い付け 2件（合計 16,851円）と、前払い 1件") });
    const [sea, ocs] = r.view.shipments;
    expect(await getPurchase(sea.purchaseId!)).toMatchObject({ kind: "import", orderNo: "6000000001", orderedOn: "2026-01-13", total: 12136, paymentMethod: "prepaid" });
    expect(await getPurchase(ocs.purchaseId!)).toMatchObject({ orderNo: "26000000002", orderedOn: "2026-01-11", total: 4715 });
    // 画面の見込みと、登録した仕入れの見込みは同じ。船便は容積で、OCS は容積の分からない商品があるので数で分ける
    const plan = (await getImportPlan(sea.purchaseId!))!;
    expect(plan.confirmedAt).toBeNull();
    expect(plan.goods.map((g) => g.unitCost)).toEqual(sea.goods.map((g) => g.unitCost));
    expect(plan.costs.map((c) => c.basis)).toEqual(["goods", "volume", "volume", "goods"]);
    expect((await getImportPlan(ocs.purchaseId!))!.costs[0].basis).toBe("qty");
    expect(await agentBalances()).toMatchObject([{ name: "イーウーパスポート", prepaid: 16400, used: 16851 }]);
    expect(await query(`SELECT name, category, box_volume_ml AS ml, auto_created AS auto, serial_required AS serial FROM core.part_models WHERE model_no = '9-1'`)).toEqual([
      { name: "テストケース 黒", category: "case", ml: 60000, auto: true, serial: false },
    ]);
    // 関税があとから来ても足せて、確定できる
    expect(await confirmImportCost(owner, sea.purchaseId!)).toMatchObject({ ok: true });
  });

  it("同じ書類をもう一度入れても、2回登録しない。部品は前と同じものに結ぶ", async () => {
    const v = await previewImport(files, {}, TODAY);
    expect(v).toMatchObject({ total: 0, needsCheck: false });
    expect(v.items.every((i) => i.known)).toBe(true);
    expect(v.deposits.map((d) => [d.recorded, d.use])).toEqual([[true, false]]);
    expect(await register({ seenTotal: 0, checked: true })).toMatchObject({ ok: false, message: expect.stringContaining("新しく登録するものがありません") });
    expect(await query(`SELECT count(*)::int AS n FROM core.purchases WHERE kind = 'import' AND supplier_order_no IN ('6000000001', '26000000002')`)).toEqual([{ n: 2 }]);
  });

  it("同時に2回押しても、1回だけ登録する。手で記録した同じ額の前払いは、既定では足さない", async () => {
    const agent = (await agentBalances())[0].id;
    await query(`UPDATE core.purchases SET supplier_order_no = 'OLD-' || supplier_order_no WHERE supplier_id = $1`, [agent]);
    await query(`UPDATE core.agent_prepayments SET note = '手で記録' WHERE supplier_id = $1`, [agent]);
    const v = await previewImport(files, {}, TODAY);
    expect(v.deposits.map((d) => [d.sameAmount, d.use])).toEqual([[true, false]]);
    const both = await Promise.all([register({ seenTotal: v.total, checked: true }), register({ seenTotal: v.total, checked: true })]);
    expect(both.map((r) => r.ok).sort()).toEqual([false, true]);
    expect((await agentBalances())[0].prepaid).toBe(16400);
  });
});
