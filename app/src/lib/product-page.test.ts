// お客様のページに出すもの（テスト用 DB・ダミーデータ）
import { afterAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { productDetail, productName } from "@/lib/product-page";

afterAll(async () => {
  await getPool().end();
});
const serialOf = async (no: string) => (await query<{ s: string }>(`SELECT product_serial AS s FROM core.units WHERE mgmt_no = $1`, [no]))[0].s;

describe("お客様のページ", () => {
  it("管理番号だけでは機種名だけ。ない番号・形のちがう番号は null", async () => {
    expect(await productName("zb-2609-0118")).toBe("ゲーミングPC RTX 5070 / Ryzen 7");
    expect(await productName("ZB-9999-9999")).toBeNull();
    expect(await productName("' OR 1=1 --")).toBeNull();
  });
  it("製品シリアルも合えば、部品と保証を返す", async () => {
    const d = await productDetail("ZB-2609-0118", await serialOf("ZB-2609-0118"), "2028-03-20");
    expect(d).toMatchObject({ registered: true, warranty: { state: "active", end: "2028-03-22", daysLeft: 2 } });
    expect(d?.parts).toHaveLength(9);
  });
  it("見せてはいけないもの（部品のシリアル・仕入れ・注文番号・人の名前）は、返す中身に入らない", async () => {
    const d = await productDetail("ZB-2609-0118", await serialOf("ZB-2609-0118"));
    expect(Object.keys(d!).sort()).toEqual(["name", "parts", "registered", "registration", "warranty"]);
    for (const p of d!.parts) expect(Object.keys(p).sort()).toEqual(["category", "maker", "modelNo", "name", "qty"]);
    const text = JSON.stringify(d);
    for (const secret of ["602-V531-4471", "ドスパラ", "DS-88120", "250-7712045-0003390", "佐藤", "98780"]) expect(text).not.toContain(secret);
  });
  it("交換して外した部品は出さない", async () => {
    const d = await productDetail("ZB-2609-0102", await serialOf("ZB-2609-0102"));
    expect(d!.parts.filter((p) => p.category === "gpu").map((p) => p.qty)).toEqual([1]);
  });
  it("製品シリアルがちがう・別の個体のもの・空なら、何も返さない", async () => {
    expect(await productDetail("ZB-2609-0118", "7KQ2M9XH4RTA")).toBeNull();
    expect(await productDetail("ZB-2609-0118", await serialOf("ZB-2609-0119"))).toBeNull();
    expect(await productDetail("ZB-2609-0118", "")).toBeNull();
    expect(await productDetail({ toString: () => "ZB-2609-0118" }, null)).toBeNull();
  });
  it("登録の案内は、受付を始めた日から、出荷済みで未登録の個体にだけ出す", async () => {
    const open = (v: string) => withActor({ kind: "system" }, (c) => c.query(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'registration_open_date'`, [v]));
    const of = async (no: string, day: string) => (await productDetail(no, await serialOf(no), day))?.registration;
    expect(await of("ZB-2609-0119", "2027-01-10")).toBeNull();
    await open('"2027-01-10"');
    expect(await of("ZB-2609-0119", "2027-01-09")).toBeNull();
    expect(await of("ZB-2609-0119", "2027-01-10")).toEqual({ state: "none", needsOrderNo: true, extension: "180日" });
    expect(await of("ZB-2609-0118", "2027-01-10")).toBeNull(); // 登録済み
    expect(await of("ZB-2610-0045", "2027-01-10")).toBeNull(); // 組立中
    await open("null");
  });
  it("FBA の倉庫にある個体は、残り日数を出さず、注文番号が要ると分かる", async () => {
    expect((await productDetail("ZB-2609-0119", await serialOf("ZB-2609-0119")))?.warranty).toEqual({ state: "needs_order" });
  });
});
