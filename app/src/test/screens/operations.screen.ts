// 画面のボタンや欄を本当に押して、結果が画面と DB の両方に出ることを確かめるテスト。
//   外に出ない操作だけを選ぶ（広告は「見送る」だけ。「承認して反映」は押さない）
//   計算や断り方の細かい確認は、lib のテストにある。ここでは、画面から処理までがつながっていることを見る
import { afterAll, beforeAll, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { createDraftFromMail } from "@/lib/purchase-drafts";
import { dosparaMail } from "@/test/mail-fixtures";
import { startScreens, type Screens } from "./start";

let screens: Screens;
let owner: number;

beforeAll(async () => {
  owner = (await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id;
  screens = await startScreens();
});

afterAll(async () => {
  await getPool().end();
  await screens?.stop();
});

it("仕入れの下書きで部品を選んで確定すると、仕入れができる", async () => {
  const draft = await createDraftFromMail(owner, dosparaMail({ orderNo: "EC0000000902" })); // 24,980円×2 と 12,980円×3
  if (!draft.ok) throw new Error(draft.message);
  const modelId = async (modelNo: string) => String((await query<{ id: number }>("SELECT id FROM core.part_models WHERE model_no = $1", [modelNo]))[0].id);
  const [board, ssd] = [await modelId("B850-ATX"), await modelId("NV4-1TB")];

  const problems = await screens.operate(screens.owner, `/purchases/drafts/${draft.id}`, async (page) => {
    await page.getByLabel("1行目の部品").selectOption(board);
    await page.getByLabel("2行目の部品").selectOption(ssd);
    await page.getByRole("button", { name: "確定して仕入れにする" }).click();
    await page.waitForURL(/\/purchases\/\d+\?new=1$/);
    await page.getByRole("heading", { level: 1, name: "ドスパラ" }).waitFor();
  });

  expect(problems).toEqual([]);
  expect(
    await query(
      `SELECT d.status, p.supplier_order_no AS "orderNo", p.total_amount::int AS total,
              (SELECT json_agg(json_build_array(l.part_model_id::text, l.qty, l.unit_price) ORDER BY l.id) FROM core.purchase_lines l WHERE l.purchase_id = p.id) AS lines
         FROM core.purchase_drafts d JOIN core.purchases p ON p.id = d.purchase_id WHERE d.id = $1`,
      [draft.id],
    ),
  ).toEqual([{ status: "confirmed", orderNo: "EC0000000902", total: 88_900, lines: [[board, 2, 24_980], [ssd, 3, 12_980]] }]);
});

it("広告の変更案を見送ると、案が画面から消え、予算は変わらない", async () => {
  await query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, synced_at) VALUES ('90000901', 'sp', 'テスト 見送り', 'ENABLED', 1000, now())`);
  const [{ id }] = await query<{ id: number }>(
    `INSERT INTO core.ad_change_proposals (kind, ad_product, campaign_id, current_value, proposed_value, reason) VALUES ('budget', 'sp', '90000901', 1000, 1200, 'テストの案') RETURNING id`,
  );

  const problems = await screens.operate(screens.owner, "/ads", async (page) => {
    const card = page.getByRole("listitem").filter({ hasText: "テストの案" }).filter({ has: page.getByRole("button", { name: "見送る" }) });
    await card.getByRole("button", { name: "見送る" }).click();
    await card.waitFor({ state: "detached" });
  });

  expect(problems).toEqual([]);
  expect(
    await query(
      `SELECT p.status, p.decided_by AS "decidedBy", p.applied_at AS "appliedAt", c.daily_budget::int AS budget
         FROM core.ad_change_proposals p JOIN core.ad_campaigns c USING (campaign_id) WHERE p.id = $1`,
      [id],
    ),
  ).toEqual([{ status: "rejected", decidedBy: owner, appliedAt: null, budget: 1000 }]);
});

it("組立担当がスマホで部品を読むと、個体に取り付く", async () => {
  const problems = await screens.operate(
    screens.assembler,
    "/assembly/ZB-2610-0045",
    async (page) => {
      // 読み取り機と同じく、どこも押さずに打って Enter。開いたときに欄にカーソルがないと、ここで落ちる
      await page.keyboard.type("PS85-2301");
      await page.keyboard.press("Enter");
      await page.getByRole("status").filter({ hasText: "PS85-2301" }).filter({ hasText: "を取り付けました" }).waitFor();
    },
    { width: 390 },
  );

  expect(problems).toEqual([]);
  expect(
    await query(
      `SELECT u.mgmt_no AS "mgmtNo", up.slot, w.email FROM core.unit_parts up
         JOIN core.units u ON u.id = up.unit_id JOIN core.part_items i ON i.id = up.part_item_id JOIN core.users w ON w.id = up.installed_by
        WHERE i.serial_no = 'PS85-2301' AND up.removed_at IS NULL`,
    ),
  ).toEqual([{ mgmtNo: "ZB-2610-0045", slot: "PSU", email: "sato@zerobit.example" }]);
});
