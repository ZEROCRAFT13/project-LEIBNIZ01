// 画面のボタンや欄を本当に押して、結果が画面と DB の両方に出ることを確かめるテスト。
//   外に出ない操作だけを選ぶ（広告は「見送る」だけ。「承認して反映」は押さない）
//   計算や断り方の細かい確認は、lib のテストにある。ここでは、画面から処理までがつながっていることを見る
import { afterAll, beforeAll, expect, it } from "vitest";
import { claimBenchmark, submitBenchmark } from "@/lib/benchmark";
import { parseBenchCode } from "@/lib/benchmark-calc";
import { getPool, query } from "@/lib/db";
import { closeMonth } from "@/lib/inventory";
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

it("新しい広告で、シリーズの出品をまとめて選ぶと、絞り込みを変えても選んだ出品だけが下書きに入る", async () => {
  const [base] = await query<{ id: number }>("SELECT sku_id::int AS id FROM core.amazon_listings WHERE seller_sku = 'ZB-G5060-R5-FBA'");
  if (!base) throw new Error("ダミーデータの出品がない");
  for (const [i, code] of ["LX-MEIR5F-5060", "LX-MEIR7X-5070", "LX-RAVR7X-5080"].entries()) {
    const [k] = await query<{ id: number }>("INSERT INTO core.skus (code, name, active, kind, amazon_fulfillment) VALUES ($1, $1, true, 'pc', 'fba') RETURNING id", [code]);
    await query("INSERT INTO core.amazon_listings (sku_id, fulfillment, seller_sku, asin) VALUES ($1, 'fba', $2, $3)", [k.id, code, `B0PICKTST${i}`]);
  }

  const problems = await screens.operate(screens.owner, "/ads/new", async (page) => {
    await page.getByText("0件を選択中").waitFor();
    await page.getByRole("button", { name: "MEI（2）" }).click();
    await page.getByRole("button", { name: "出ている2件をすべて選ぶ" }).click();
    await page.getByRole("button", { name: "RAV（1）" }).click();
    await page.getByText("2件を選択中").waitFor();
    // 名前に「主力」と入れると、機種の役割にチェックが入る
    await page.getByLabel("キャンペーン名").fill("画面テスト 主力");
    await page.getByText("2機種を「主力」にします。").waitFor();
    await page.getByLabel("1日の予算（円）", { exact: true }).fill("100");
    await page.getByRole("button", { name: "下書きを保存（まだ作りません）" }).click();
    await page.waitForURL((u) => u.pathname === "/ads");
  });

  expect(problems).toEqual([]);
  expect(
    await query(
      `SELECT l.seller_sku AS sku FROM core.ad_campaign_drafts d JOIN core.ad_draft_listings x ON x.draft_id = d.id JOIN core.amazon_listings l ON l.id = x.listing_id
        WHERE d.name = '画面テスト 主力' ORDER BY x.position`,
    ),
  ).toEqual([{ sku: "LX-MEIR5F-5060" }, { sku: "LX-MEIR7X-5070" }]);
  expect(await query("SELECT k.code FROM core.ad_sku_roles r JOIN core.skus k ON k.id = r.sku_id WHERE r.role = 'main' AND k.code LIKE 'LX-%' ORDER BY k.code")).toEqual([{ code: "LX-MEIR5F-5060" }, { code: "LX-MEIR7X-5070" }]);
});

it("キャンペーンの ASIN の一覧から、同じ出品を選んだ新しい広告を開ける。ASIN を貼っても選べる", async () => {
  await query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting, synced_at) VALUES ('90000902', 'sp', '画面テスト ASIN', 'ENABLED', 100, 'auto', now())`);
  await query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state) VALUES ('90000912', '90000902', 'sp', 'テスト', 'ENABLED')`);
  await query(`INSERT INTO core.ad_ads (ad_id, ad_group_id, campaign_id, ad_product, state, asins, seller_skus) VALUES ('90000922', '90000912', '90000902', 'sp', 'ENABLED', '{B0ZBDUMMY1}', '{ZB-G5060-R5-FBA}')`);

  const problems = await screens.operate(screens.owner, "/ads", async (page) => {
    await page.getByText("画面テスト ASIN").first().click();
    const row = page.getByRole("row").filter({ hasText: "画面テスト ASIN" });
    await row.getByText("B0ZBDUMMY1").waitFor();
    await row.getByRole("link", { name: "この出品で新しい広告を作る" }).click();
    await page.getByText("1件を選択中").waitFor();
    await page.getByRole("button", { name: "選択をすべて外す" }).click();
    await page.getByLabel("出品を探す").fill("B0ZBDUMMY1 B0NOTFOUND");
    await page.getByText("広告できる出品にない ASIN：B0NOTFOUND").waitFor();
    await page.getByRole("button", { name: "出ている1件をすべて選ぶ" }).click();
    await page.getByText("1件を選択中").waitFor();
  });

  expect(problems).toEqual([]);
});

it("想定敵を登録して、想定敵への広告の下書きを作れる", async () => {
  // 前のテストで足したキャンペーンが残っていると、広告の1日の上限を超えて下書きを作れない
  await query("UPDATE core.ad_campaigns SET state = 'PAUSED' WHERE campaign_id LIKE '900009%'");
  const problems = await screens.operate(screens.owner, "/ads/focus", async (page) => {
    const add = async (stance: string, value: string) => {
      await page.getByLabel("当てるか").selectOption(stance);
      await page.getByLabel("ASIN・商品ページの URL・ブランド名").fill(value);
      await page.getByRole("button", { name: "登録する" }).click();
      await page.getByRole("button", { name: `${value} を外す` }).waitFor();
    };
    await add("target", "B0ZZRIVAL1");
    await add("target", "テスト競合社");
    await add("avoid", "B0ZZAVOID1");
    const form = page.getByRole("region", { name: "想定敵への広告" });
    await form.getByLabel("出品を探す").fill("B0ZBDUMMY1");
    await form.getByRole("button", { name: "出ている1件をすべて選ぶ" }).click();
    await form.getByLabel("合わせた1日の予算（円）").fill("200");
    await form.getByRole("button", { name: "想定敵への広告の下書きを作る" }).click();
    await page.waitForURL((u) => u.pathname === "/ads");
  });
  expect(problems).toEqual([]);
  expect(await query("SELECT targeting, daily_budget, sp_targets->0->>'id' AS asin, jsonb_array_length(keywords) AS kw FROM core.ad_campaign_drafts WHERE purpose = 'rival' ORDER BY targeting")).toEqual([
    { targeting: "manual", daily_budget: 100, asin: null, kw: 3 },
    { targeting: "product", daily_budget: 100, asin: "B0ZZRIVAL1", kw: 0 },
  ]);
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

it("登録のない JAN を読み、型番を選んで原価とシリアルを入れると、仕入れなしで在庫に入る。締めた月の末にあった分は、評価に並べて出る", async () => {
  expect(await closeMonth({ kind: "user", userId: owner }, "2026-10-01", "2026-12-01")).toMatchObject({ ok: true });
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
    await page.getByLabel("前の月の末に、もうあったか").selectOption("2026-10-01");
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
  expect(
    await screens.operate(screens.owner, "/finance/inventory", async (page) => {
      await page.getByText("2026-10 の末にあって、締めたあとで在庫に入れた部品：2個").waitFor();
      await page.getByText(/あとから ¥6,000/).first().waitFor();
    }),
  ).toEqual([]);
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

it("②の検品で自動検査のコードを出し、結果が届くと、測った値が画面に入って記録される", async () => {
  const [{ id, no }] = await query<{ id: number; no: string }>(
    `INSERT INTO core.units (mgmt_no, sku_id, status, assembled_by, assembled_at)
     SELECT 'ZB-2612-0901', (SELECT id FROM core.skus LIMIT 1), 'inspecting', id, now() FROM core.users WHERE email = 'sato@zerobit.example' RETURNING id, mgmt_no AS no`,
  );
  await query(
    `INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by) VALUES ($1, 'assembled', 'wiring', 'local:y.jpg', repeat('e', 64), 'image/jpeg', 1, $2)`,
    [id, owner],
  );
  await query(`INSERT INTO core.inspections (unit_id, inspector_id, stage, result) VALUES ($1, $2, 'assembled', 'pass')`, [id, owner]);

  const problems = await screens.operate(screens.owner, `/inspection/${no}`, async (page) => {
    await page.getByRole("button", { name: "自動検査を始める" }).click();
    const code = parseBenchCode(await page.getByText(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/).innerText());
    const claimed = await claimBenchmark(code!, "1.0.0");
    if (claimed.status !== "ok") throw new Error("コードが使えない");
    const results = [["cpu_max_c", 81.5], ["gpu_max_c", 70], ["stress_minutes", 60], ["cinebench_multi", 1234]] as const;
    await submitBenchmark(claimed.token, {
      parts: { cpu: null, gpus: [], disks: [] },
      results: results.map(([metric, value]) => ({ metric, value, error: null, toolVersion: null, conditions: null })),
    });
    await page.reload();
    await page.getByText("結果が届きました").waitFor();
    await page.getByText("1,234 点").waitFor();
    await page.getByText("不合格", { exact: true }).click();
    await page.getByText("この段階をやり直す").click();
    await page.getByLabel(/理由|メモ/).last().fill("画面のテスト");
    await page.getByRole("button", { name: /記録/ }).click();
    await page.getByRole("listitem").filter({ hasText: "自動検査" }).filter({ hasText: "CPU 81.5℃" }).waitFor();
    await page.goto(new URL(`/inspection/${no}/report`, page.url()).href);
    await page.getByRole("alert").filter({ hasText: "に合格すると刷れます" }).waitFor();
  });

  expect(problems).toEqual([]);
  expect(await query(`SELECT max_cpu_temp_c AS cpu, stress_test_minutes AS min FROM core.inspections WHERE unit_id = $1 AND benchmark_run_id IS NOT NULL`, [id])).toEqual([{ cpu: 81.5, min: 60 }]);
});

it("修理の画面で部品を交換すると、在庫から出て、取り消すと元に戻る", async () => {
  const no = "ZB-2609-0118"; // 受付待ちの修理がある
  const [p] = await query<{ up: number; code: string }>(
    `SELECT up.id AS up, x.serial_no AS code FROM core.unit_parts up JOIN core.units u ON u.id = up.unit_id JOIN core.part_items p ON p.id = up.part_item_id JOIN core.part_models pm ON pm.id = p.part_model_id
       JOIN core.part_models xm ON xm.category = pm.category JOIN core.part_items x ON x.part_model_id = xm.id AND x.status = 'in_stock' AND x.asset_class = 'parts_inventory' AND x.serial_no IS NOT NULL
      WHERE u.mgmt_no = $1 AND up.removed_at IS NULL ORDER BY up.id, x.id LIMIT 1`,
    [no],
  );
  const status = async () => (await query<{ s: string }>("SELECT status AS s FROM core.part_items WHERE serial_no = $1", [p.code]))[0].s;
  const problems = await screens.operate(screens.owner, "/repairs", async (page) => {
    const card = page.locator("section").filter({ hasText: no }).first();
    await card.getByLabel("無償か有償かの見込み").selectOption("warranty");
    await card.getByLabel("送り先と送り方の案内").fill("ダミーの送り先");
    await card.getByRole("button", { name: "受付を認める" }).click();
    await card.getByLabel("届いた本体の管理番号").fill(no);
    await card.getByRole("button", { name: "到着を記録する" }).click();
    await card.getByLabel("無償で直す理由").selectOption("warranty");
    await card.getByRole("button", { name: "無償で修理を始める" }).click();
    await card.getByText("部品を交換した", { exact: true }).click();
    await card.getByLabel(/^外した部品(?!を)/).selectOption(String(p.up));
    await card.getByLabel("外した部品をどうするか").selectOption("in_rma");
    await card.getByLabel("付けた部品のバーコード（シリアル）").fill(p.code);
    await card.getByLabel("交換した理由").fill("ダミーの故障");
    await card.getByRole("button", { name: "交換を記録する" }).click();
    await card.getByText("外した部品はメーカー保証に出す").waitFor();
    expect(await status()).toBe("installed");
    await card.getByRole("button", { name: "取り消して元の部品に戻す" }).click();
    await card.getByText("まだありません。").waitFor();
  });
  expect(problems).toEqual([]);
  expect(await status()).toBe("in_stock");
});

it("キャンペーンの一覧で入札とクリック単価が見え、まとめて直して送れる", async () => {
  await query(`INSERT INTO core.ad_campaigns (campaign_id, ad_product, name, state, daily_budget, targeting, synced_at) VALUES ('90000903', 'sp', '画面テスト 入札', 'ENABLED', 100, 'auto', now())`);
  await query(`INSERT INTO core.ad_groups (ad_group_id, campaign_id, ad_product, name, state, default_bid) VALUES ('90000913', '90000903', 'sp', 'テスト', 'ENABLED', 40)`);
  await query(`INSERT INTO core.ad_targets (target_id, campaign_id, ad_group_id, ad_product, level, target_type, negative, match_type, expression, state, bid) VALUES
    ('90000923', '90000903', '90000913', 'sp', 'ad_group', 'theme', false, 'KEYWORDS_CLOSE_MATCH', 'KEYWORDS_CLOSE_MATCH', 'ENABLED', NULL),
    ('90000924', '90000903', '90000913', 'sp', 'ad_group', 'theme', false, 'KEYWORDS_LOOSE_MATCH', 'KEYWORDS_LOOSE_MATCH', 'ENABLED', 50)`);
  await query(`INSERT INTO core.ad_campaign_daily (metric_date, campaign_id, impressions, clicks, cost, sales, orders, units) VALUES ((now() AT TIME ZONE 'Asia/Tokyo')::date - 1, '90000903', 100, 3, 100, 0, 0, 0)`);

  const problems = await screens.operate(screens.owner, "/ads", async (page) => {
    page.on("dialog", (d) => void d.accept());
    const row = page.getByRole("row").filter({ hasText: "画面テスト 入札" });
    await row.getByText("33円").waitFor();
    await row.getByText("40〜50円").click();
    await row.getByLabel("全部をそろえる入札（円）").fill("101");
    await row.getByRole("button", { name: "そろえる" }).click();
    await row.getByText("1日の予算 100円を超えています").waitFor();
    await row.getByRole("button", { name: "10%上げる" }).click();
    expect(await row.getByLabel("オート：ほぼ一致の入札（円）").inputValue()).toBe("44");
    await row.getByRole("button", { name: "入札を変える（2件）" }).click();
    await row.getByText("この環境では広告 API を使えません").waitFor();
  });

  expect(problems).toEqual([]);
});
