// 画面のボタンや欄を本当に押して、結果が画面と DB の両方に出ることを確かめるテスト。
//   外に出ない操作だけを選ぶ（広告は「見送る」だけ。「承認して反映」は押さない）
//   計算や断り方の細かい確認は、lib のテストにある。ここでは、画面から処理までがつながっていることを見る
import { afterAll, beforeAll, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { createDraftFromMail } from "@/lib/purchase-drafts";
import { importFiles } from "@/test/import-docs-fixtures";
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

it("輸入の書類を入れて、推測の行を確かめて登録すると、便ごとの買い付けができる", async () => {
  const files = (await importFiles()).map((f) => ({ name: f.name, mimeType: "application/octet-stream", buffer: Buffer.from(f.bytes) }));
  const problems = await screens.operate(screens.owner, "/imports/upload", async (page) => {
    await page.getByLabel("輸入の書類").setInputFiles(files);
    await page.getByRole("heading", { name: "船便 6000000001" }).waitFor();
    const register = page.getByRole("button", { name: "登録", exact: true });
    if (await register.isEnabled()) throw new Error("確かめる前に登録できる");
    // 部品の名前を直すと、計算し直すまで登録できない
    await page.getByLabel("部品の名前").first().fill("画面テストのケース");
    await page.getByRole("button", { name: "計算し直す" }).click();
    await page.getByRole("cell", { name: "画面テストのケース" }).waitFor();
    await page.getByLabel("「要確認」の行を、書類と見比べて確かめた").check();
    await register.click();
    await page.getByRole("status").filter({ hasText: "買い付け 2件" }).waitFor();
  });

  expect(problems).toEqual([]);
  expect(
    await query(`SELECT supplier_order_no AS "orderNo", total_amount::int AS total FROM core.purchases WHERE supplier_order_no IN ('6000000001', '26000000002') ORDER BY 1`),
  ).toEqual([{ orderNo: "26000000002", total: 4715 }, { orderNo: "6000000001", total: 12136 }]);
});

it("登録のない JAN を読み、型番を選んで原価とシリアルを入れると、仕入れなしで在庫に入る", async () => {
  await query(
    `INSERT INTO core.part_models (category, maker, model_no, name, serial_required) VALUES ('ssd', 'TEST', 'OLD-SSD', '画面テスト 手持ちSSD', true)`,
  );
  const problems = await screens.operate(screens.owner, "/purchases/stock", async (page) => {
    await page.keyboard.type("4900000000986");
    await page.keyboard.press("Enter");
    await page.getByText("覚える JAN：4900000000986").waitFor();
    await page.getByLabel("商品のバーコード（JAN）").fill("old-ssd");
    await page.getByRole("button", { name: "探す" }).click();
    await page.getByRole("link", { name: /画面テスト 手持ちSSD/ }).click();
    await page.getByLabel("1個の原価（税抜・円）").fill("3,000");
    await page.getByLabel("理由").selectOption("old_parts");
    for (const serial of ["OLD-1", "OLD-2"]) {
      await page.getByLabel(/^シリアル/).fill(serial);
      await page.keyboard.press("Enter");
      await page.getByRole("status").filter({ hasText: serial }).filter({ hasText: "在庫に入れました" }).waitFor();
      // 続けて入れられるように、選んだ理由は残る
      if ((await page.getByLabel("理由").inputValue()) !== "old_parts") throw new Error("選んだ理由が消えている");
    }
  });

  expect(problems).toEqual([]);
  expect(
    await query(
      `SELECT i.serial_no AS serial, i.cost_excl_tax::int AS cost, i.purchase_line_id AS line, m.jan_code AS jan
         FROM core.part_items i JOIN core.part_models m ON m.id = i.part_model_id WHERE m.model_no = 'OLD-SSD' ORDER BY 1`,
    ),
  ).toEqual(["OLD-1", "OLD-2"].map((serial) => ({ serial, cost: 3000, line: null, jan: "4900000000986" })));
});

it("書類カメラで撮って保存すると、開いている仕入れにつき、シリアルの欄のカーソルは動かない", async () => {
  const [{ id }] = await query<{ id: number }>(
    `SELECT l.purchase_id AS id FROM core.purchase_lines l JOIN core.purchases p ON p.id = l.purchase_id JOIN core.part_models m ON m.id = l.part_model_id
      WHERE p.status NOT IN ('cancelled', 'received') AND m.serial_required
        AND (SELECT count(*) FROM core.part_items i WHERE i.purchase_line_id = l.id) < l.qty - l.closed_qty ORDER BY l.id LIMIT 1`,
  );
  const problems = await screens.operate(screens.owner, `/purchases/${id}`, async (page) => {
    const camera = page.getByRole("complementary", { name: "書類カメラ" });
    await camera.getByRole("button", { name: "書類カメラを使う" }).click();
    await camera.getByRole("button", { name: "USB の映像" }).click();
    await camera.getByText(/画質 \d+×\d+/).waitFor();
    const serial = page.getByLabel("箱のシリアル（バーコードを読む）").first();
    await serial.focus();

    await camera.getByRole("button", { name: "保証書" }).click();
    await camera.getByRole("button", { name: "撮る（F9）" }).click();
    await camera.getByRole("img", { name: "撮った写真" }).waitFor();
    await camera.getByRole("button", { name: "撮り直す" }).click();
    await page.keyboard.press("F9"); // 撮る
    await camera.getByRole("img", { name: "撮った写真" }).waitFor();
    await page.keyboard.press("F9"); // 保存
    await camera.getByRole("status").filter({ hasText: "を保存しました" }).waitFor();
    await page.getByRole("main").getByRole("link", { name: /^保証書 .+\.jpg$/ }).waitFor();
    if (!(await serial.evaluate((e) => e === document.activeElement))) throw new Error("シリアルの欄からカーソルが動いた");
  });

  expect(problems).toEqual([]);
  // 撮り直した1枚目は入らない
  expect(
    await query(
      `SELECT d.kind, d.mime_type AS mime, d.source FROM core.documents d JOIN core.document_links l ON l.document_id = d.id
        WHERE l.entity_type = 'purchase' AND l.entity_id = $1 AND d.original_name LIKE '保証書 %.jpg'`,
      [id],
    ),
  ).toEqual([{ kind: "warranty_card", mime: "image/jpeg", source: "upload" }]);
});

it("スマホの撮影用のページは、合図が来ると写真を撮って送る", async () => {
  const problems = await screens.operate(
    screens.owner,
    "/documents/camera",
    async (page) => {
      await page.getByText("PC で「撮る」を押すと、ここで撮ります。").waitFor();
      const shot = await page.evaluate(async () => {
        const asked = await fetch("/documents/camera/shots", { method: "POST" });
        const { id } = (await asked.json()) as { id: string };
        for (let i = 0; i < 40; i++) {
          const r = await fetch(`/documents/camera/shots/${id}`);
          if (r.status !== 202) return { status: r.status, type: r.headers.get("content-type"), bytes: (await r.arrayBuffer()).byteLength };
          await new Promise((ok) => setTimeout(ok, 200));
        }
        return null;
      });
      if (shot?.status !== 200 || !/^image\/(jpeg|png)$/.test(shot.type ?? "") || shot.bytes < 1000) throw new Error(`写真が届かない: ${JSON.stringify(shot)}`);
      await page.getByRole("status").filter({ hasText: "PC に送りました" }).waitFor();
    },
    { width: 390 },
  );
  expect(problems).toEqual([]);
});

it("PC の書類カメラで撮ると、スマホが撮った写真が届き、確かめて保存すると仕入れにつく", async () => {
  const [{ id }] = await query<{ id: number }>("SELECT max(id) AS id FROM core.purchases WHERE status <> 'cancelled'");
  await query("UPDATE core.camera_phones SET seen_at = now() - interval '1 hour'"); // 前のテストで開いたスマホ
  const problems = await screens.operate(screens.owner, `/purchases/${id}`, async (page) => {
    const camera = page.getByRole("complementary", { name: "書類カメラ" });
    // 前のテストで開いた設定を、この PC が覚えているので、もう開いている
    await camera.getByRole("button", { name: "高画質（スマホのページ）" }).click();
    await camera.getByRole("img", { name: "撮影用のページの QR" }).waitFor();

    const phone = await page.context().newPage();
    try {
      await phone.goto(new URL("/documents/camera", page.url()).href);
      await phone.getByText("PC で「撮る」を押すと、ここで撮ります。").waitFor();
      await camera.getByRole("button", { name: "向きを回す" }).click();
      await camera.getByRole("button", { name: "納品書" }).click();
      await page.keyboard.press("F9"); // 撮る
      await camera.getByRole("img", { name: "撮った写真" }).waitFor();
      await phone.getByRole("status").filter({ hasText: "PC に送りました" }).waitFor();
      await page.keyboard.press("F9"); // 保存
      await camera.getByRole("status").filter({ hasText: "を保存しました" }).waitFor();
    } finally {
      await phone.close();
    }
  });
  expect(problems).toEqual([]);
  expect(
    await query(
      `SELECT d.kind, d.mime_type AS mime, (SELECT count(*)::int FROM core.camera_shots) AS left FROM core.documents d JOIN core.document_links l ON l.document_id = d.id
        WHERE l.entity_type = 'purchase' AND l.entity_id = $1 AND d.original_name LIKE '納品書 %.jpg'`,
      [id],
    ),
  ).toEqual([{ kind: "delivery_note", mime: "image/jpeg", left: 0 }]);
});
