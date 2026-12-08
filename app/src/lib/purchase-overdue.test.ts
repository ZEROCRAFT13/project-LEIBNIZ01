// 在庫反映が遅れている仕入れの ToDo（テスト用 DB。ダミーデータ）
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { parsePurchaseInput } from "@/lib/purchase-calc";
import { checkOverduePurchases } from "@/lib/purchase-overdue";
import { closeLine, createPurchase, getPurchase, listSuppliers } from "@/lib/purchasing";

let owner: number;
let purchaseId: number;

const task = async () =>
  (
    await query<{ status: string; title: string; role_code: string }>(
      `SELECT status, title, role_code FROM core.tasks WHERE source_ref = $1 ORDER BY id DESC LIMIT 1`,
      [`purchase:overdue:${purchaseId}`],
    )
  )[0];

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  const supplier = (await listSuppliers()).find((s) => s.name === "ドスパラ")!.id;
  const [model] = await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = 'MT-ATX'");
  const parsed = parsePurchaseInput(
    {
      supplierId: String(supplier),
      orderNo: "OVERDUE-1",
      orderedOn: "2026-11-01",
      paymentMethod: "card",
      tax: "",
      lines: [{ partModelId: String(model.id), description: "", qty: "2", unitPrice: "8980" }],
    },
    "2026-11-01",
  );
  if (!parsed.ok) throw new Error(parsed.errors.join());
  purchaseId = await createPurchase(owner, parsed.value);
});

afterAll(async () => {
  await getPool().end();
});

describe("在庫反映が遅れている仕入れを知らせる", () => {
  it("注文から10日までは知らせない。11日目に ToDo を出す。2回呼んでも1件", async () => {
    await checkOverduePurchases("2026-11-11");
    expect(await task()).toBeUndefined();
    await checkOverduePurchases("2026-11-12");
    expect(await task()).toMatchObject({ status: "todo", title: expect.stringContaining("OVERDUE-1"), role_code: "factory_manager" });
    await checkOverduePurchases("2026-11-13");
    const [n] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.tasks WHERE source_ref = $1`, [
      `purchase:overdue:${purchaseId}`,
    ]);
    expect(n.n).toBe(1);
  });

  it("届かない分を全部閉じると取消になり、次の見回りで ToDo を閉じる", async () => {
    const line = (await getPurchase(purchaseId))!.lines[0];
    expect(await closeLine(owner, line.id, "2", "cancelled")).toMatchObject({ ok: true });
    expect((await getPurchase(purchaseId))!.status).toBe("cancelled");
    await checkOverduePurchases("2026-11-14");
    expect((await task()).status).toBe("done");
  });
});
