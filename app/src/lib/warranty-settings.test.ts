// 登録で延びる保証の長さの設定（テスト用 DB）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, withActor } from "@/lib/db";
import { getWarrantySettings, saveExtension, saveOpenDate } from "@/lib/warranty-settings";

const actor = { kind: "system" } as const;
let id = 0;
beforeAll(async () => {
  id = await withActor(actor, async (c) => (await c.query<{ id: number }>(`INSERT INTO core.listing_series (key, name) VALUES ('wtest', '保証の確認用') RETURNING id::int AS id`)).rows[0].id);
});
afterAll(async () => {
  await getPool().end();
});
const mine = async () => (await getWarrantySettings()).series.find((s) => s.id === id)?.extension;

describe("保証の設定", () => {
  it("標準ははじめ180日。変えられるが、空にはできない", async () => {
    expect((await getWarrantySettings()).standard).toBe("180 days");
    expect((await saveExtension(actor, null, "", "days")).ok).toBe(false);
    expect((await saveExtension(actor, null, "12", "months")).ok).toBe(true);
    expect((await getWarrantySettings()).standard).toBe("12 months");
  });
  it("製品登録の受付は、はじめは止まっている。メールを送れない環境・おかしな日付では始められず、空にすると止まる", async () => {
    const open = async () => (await getWarrantySettings()).openDate;
    expect(await open()).toBeNull();
    expect((await saveOpenDate(actor, "2027-01-10", false)).ok).toBe(false);
    for (const bad of ["2027-02-30", "2027/01/10", "あした"]) expect((await saveOpenDate(actor, bad, true)).ok).toBe(false);
    expect(await open()).toBeNull();
    expect((await saveOpenDate(actor, "2027-01-10", true)).ok).toBe(true);
    expect(await open()).toBe("2027-01-10");
    expect((await saveOpenDate(actor, "", false)).ok).toBe(true); // 止めるのは、いつでもできる
    expect(await open()).toBeNull();
  });
  it("シリーズごとに変え、空にすると標準に戻る。おかしな値とないシリーズは止める", async () => {
    expect(await mine()).toBeNull();
    expect((await saveExtension(actor, id, "90", "days")).ok).toBe(true);
    expect(await mine()).toBe("90 days");
    expect((await saveExtension(actor, id, "99999", "days")).ok).toBe(false);
    expect(await mine()).toBe("90 days");
    expect((await saveExtension(actor, id, "", "days")).ok).toBe(true);
    expect(await mine()).toBeNull();
    expect((await saveExtension(actor, 2_000_000_000, "1", "days")).ok).toBe(false);
  });
});
