// 主な画面を、ダミーデータ（db/seeds）を入れた DB で開くだけのテスト。
//   代表：エラーにならず、決まった見出しが出て、PC の幅で横にはみ出さない
//   組立担当：組立とシールだけを開ける。ほかの画面は開けず、組立に回る。スマホで使う組立は、スマホの幅で開く（シールは事務所の PC で刷る）
// 画面を足したら、SCREENS に足す。落ちたときに名前で分かるよう、1画面を1件にする
import type { Locator, Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query, withActor } from "@/lib/db";
import { confirmDirectOrder, createDirectOrder } from "@/lib/direct";
import { linkUnit, markFbmShipped, setOrderTracking, updateFbmOrderInfo } from "@/lib/fbm";
import { startUnit } from "@/lib/assembly";
import { todayJst } from "@/lib/format";
import { customerTokenForTest, orderTokenForTest } from "@/lib/pii/test-login";
import { createDraftFromMail } from "@/lib/purchase-drafts";
import { dosparaMail } from "@/test/mail-fixtures";
import { startScreens, type Screens } from "./start";

const ASSEMBLING = "ZB-2610-0045";
const AT_FBA = "ZB-2609-0119";
const FBM_ORDER = "503-0000000-0000101";
const DIRECT_ORDER = "LX-1001";
const DRAFT_ORDER = "EC0000000901";

type Screen = {
  name: string;
  /** {…} は、beforeAll で調べた値に置き換える */
  path: string;
  heading: string | RegExp;
  /** 見出し（h1）がなく、管理番号を大きく出す画面 */
  noHeading?: true;
  /** 組立担当がスマホで使う画面 */
  phone?: true;
  /** 代表が開いたときに、見えているはずの中身。{…} は path と同じ */
  contains?: string[];
};

// 広告の画面の中身（db/seeds/0007_dev_ads.sql）。欄ごとに1つ以上。画面を整理して欄を移したら、ここも移した先に合わせる
const ADS = [
  "上限 10,000円・配信中の合計 6,500円・残り 3,500円", // 広告の1日の上限
  "配信中 3件・一時停止 1件", // キャンペーン（削除したものは数えない）
  "ダミー SD 見た人にもう一度",
  "自動運用中（2件）", // 時間帯の自動運用
  "承認：{approvedAt}", // 日時は日本時間で出る（アプリは UTC で動いている）
  "{changedAt} ダミー SP マニュアル RTX 5070：",
  "ダミーの気づき：夜の時間帯に売れています。", // Claude の気づき
  "1日の予算 3,000円 → 3,600円", // 承認待ち
  "入札 90円 → 84円（ゲーミングpc rtx5070 EXACT）",
  "キーワード「ゲーミングpc rtx5070 白」を完全一致で追加",
  "検索語句「ゲーミングノートパソコン」を完全一致で除外",
  "ダミーの補足：夜の時間帯に予算が足りていません。",
  "前回の反映のエラー：ダミー：Amazon の返事がありませんでした",
  "ダミー下書き SP マニュアル", // 新しい広告（下書き）
  "ダミー下書き SP 商品ターゲティング",
  "ダミー下書き SB 動画",
  "ダミー下書き SD オーディエンス",
  "検索語句「ゲーミングチェア」を完全一致で除外", // 最近決まった案・変えたこと
  "（画面で直接）",
  "114,660円", // シリーズごとの広告と TACoS（30日の広告費。SP 78,720＋SB 27,300＋SD 8,640）
  "ダミー 次のセール", // セール
  "表示 14,880・クリック 93・広告費 7,626円・注文 1・売上 349,800円",
  "クリック率 0.58% → 0.62%", // 週1回の診断
  "目安を満たした週：0／4週", // 関連性の除外
  "ZB-G5060-R5 ゲーミングPC RTX 5060 Ti / Ryzen 5", // 機種の役割
  "昇格させたい語句 1件（ゲーミングpc rtx5060ti）", // マニュアルを作る案
  "ゲーミングpc デスクトップ", // 検索語句
];

// ホーム（/）は home.screen.ts で開く
const SCREENS: Screen[] = [
  { name: "ToDo", path: "/todo", heading: "ToDo" },
  { name: "仕入れの一覧", path: "/purchases", heading: "仕入れ・入荷" },
  { name: "仕入れの詳細", path: "/purchases/{purchase}", heading: "ドスパラ" },
  { name: "仕入れの下書きの一覧", path: "/purchases/drafts", heading: "メールから仕入れの下書き" },
  { name: "仕入れの下書き", path: "/purchases/drafts/{draft}", heading: `下書き：${DRAFT_ORDER}` },
  { name: "仕入れの記録なしで在庫に入れる", path: "/purchases/stock", heading: "仕入れの記録なしで在庫に入れる" },
  { name: "輸入", path: "/imports", heading: "輸入（代行業者の買い付けと前払い）" },
  { name: "輸入の書類から登録", path: "/imports/upload", heading: "輸入の書類から登録" },
  { name: "検品", path: "/inspection", heading: "検品" },
  { name: "検品の個体", path: `/inspection/${AT_FBA}`, heading: AT_FBA, noHeading: true },
  { name: "個体トレース", path: "/trace", heading: "個体トレース" },
  { name: "個体の履歴", path: `/trace/${AT_FBA}`, heading: "個体の履歴" },
  { name: "FBA", path: "/fba", heading: "FBA" },
  { name: "自社出荷", path: "/fbm", heading: "自社出荷（Amazon）" },
  { name: "自社出荷の注文", path: "/fbm/{order}", heading: FBM_ORDER },
  { name: "直販の注文", path: "/direct", heading: "直販の注文", contains: [DIRECT_ORDER, "確定がまだ", "この文面で、お客様に送れるようにする"] },
  { name: "直販の注文の詳細", path: "/direct/{direct}", heading: DIRECT_ORDER, contains: ["注文を確定する"] },
  { name: "自社出荷の納品書（個体がそろうまでは刷れない）", path: "/fbm/{order}/print", heading: "納品書は、出荷する個体を全部結びつけると刷れます（いま 0 / 1台）。", noHeading: true },
  { name: "売上", path: "/sales", heading: "売上サマリー" },
  { name: "会計：売上・入金", path: "/finance", heading: "売上・入金（Amazon）" },
  { name: "会計：在庫の評価", path: "/finance/inventory", heading: "在庫の評価（棚卸）" },
  { name: "会計：機種ごとの粗利", path: "/finance/profit", heading: "機種ごとの粗利（Amazon）" },
  { name: "広告の運用", path: "/ads", heading: "広告の運用", contains: ADS },
  { name: "新しい広告", path: "/ads/new", heading: /^新しい広告/, contains: ["FBA・ZB-G5060-R5-FBA・B0ZBDUMMY1", "広告の1日の上限の残り：1,000円"] },
  { name: "自社商品と想定敵の広告", path: "/ads/focus", heading: "自社商品と想定敵の広告", contains: ["まだありません。"] },
  { name: "出品台帳", path: "/listing", heading: "シリーズ" },
  { name: "受信箱", path: "/inbox", heading: "受信箱" },
  { name: "製品登録の申し込み", path: "/registrations", heading: "製品登録" },
  { name: "メーカー保証（RMA）", path: "/repairs/rma", heading: "メーカー保証（RMA）", contains: ["602-V531-3001", "RMA-24-1188"] },
  { name: "修理", path: "/repairs", heading: "修理", contains: ["受付待ち", "電源が入らない。ファンも回らない"] },
  { name: "自社用の部品", path: "/internal", heading: "自社用の部品と機器" },
  { name: "書類", path: "/documents", heading: "書類" },
  { name: "設定", path: "/settings", heading: "設定" },
  { name: "保証の設定", path: "/settings/warranty", heading: "保証", contains: ["標準", "シリーズごと"] },
  { name: "Gmail の取り込み", path: "/settings/gmail", heading: /Gmail/, contains: ["ショップごとの結果"] },
];

const FOR_ASSEMBLY: Screen[] = [
  { name: "組立", path: "/assembly", heading: "組立", phone: true },
  { name: "組立の個体", path: `/assembly/${ASSEMBLING}`, heading: ASSEMBLING, noHeading: true, phone: true },
  { name: "管理番号シール", path: "/labels", heading: "管理番号シール" },
  { name: "シールの印刷", path: `/labels/print?u=${ASSEMBLING}&set=both`, heading: "シールを印刷", contains: ["S/N ", "・箱用", "24mm のテープ用です"] },
  { name: "シールの印刷（18mm テープ）", path: `/labels/print?u=${ASSEMBLING}&set=both&tape=18`, heading: "シールを印刷", contains: ["S/N ", "・箱用", "18mm のテープ用です"] },
];

let screens: Screens;
const values: Record<string, string | number> = {};
const fill = (text: string) => text.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
const pathOf = (s: Screen) => fill(s.path);

const opens = async (who: "owner" | "assembler", s: Screen, width: number) => {
  const path = pathOf(s);
  expect(await screens.open(screens[who], path, { width, title: s.noHeading && String(s.heading), contains: s.contains?.map(fill) })).toEqual({
    at: path,
    headings: [typeof s.heading === "string" ? s.heading : expect.stringMatching(s.heading)],
    overflow: 0,
    problems: [],
  });
};

beforeAll(async () => {
  const idOf = async (sql: string, value: string) => (await query<{ id: number }>(sql, [value]))[0].id;
  values.purchase = await idOf("SELECT p.id FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id WHERE s.name = $1 ORDER BY p.id LIMIT 1", "ドスパラ");
  const direct = await createDirectOrder((await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'"))[0].id, {
    orderNo: DIRECT_ORDER, orderedAt: new Date(), shipBy: null, skuId: Number(await idOf("SELECT id FROM core.skus WHERE code = $1", "ZB-G5060-R5")), qty: 1, totalAmount: 199800, note: null,
  });
  values.direct = String((direct as { id: number }).id);
  values.order = await idOf("SELECT id FROM core.orders WHERE external_order_no = $1", FBM_ORDER);
  // 下書きは db/seeds にないので、作り物の注文確認メールから作る
  const owner = await idOf("SELECT id FROM core.users WHERE email = $1", "owner@zerobit.example");
  const draft = await createDraftFromMail(owner, dosparaMail({ orderNo: DRAFT_ORDER }));
  if (!draft.ok) throw new Error(draft.message);
  values.draft = draft.id;
  // 日本時間の文字は、画面の関数（lib/format）を通さず、DB で作って比べる
  const jst = (column: string) => `to_char(${column} AT TIME ZONE 'Asia/Tokyo', 'YYYY-MM-DD HH24:MI')`;
  Object.assign(
    values,
    (await query(`SELECT (SELECT ${jst("approved_at")} FROM core.ad_pacing_rules WHERE status = 'active') AS "approvedAt",
                         (SELECT ${jst("at")} FROM core.ad_auto_changes WHERE campaign_id = '44000002') AS "changedAt"`))[0],
  );
  screens = await startScreens();
});

afterAll(async () => {
  await getPool().end();
  await screens?.stop();
});

describe.concurrent("代表は、主な画面を開ける（PC の幅）", () => {
  it.each([...SCREENS, ...FOR_ASSEMBLY])("$name", (s) => opens("owner", s, 1280));
});

describe("シールの印刷", () => {
  it.each([18, 24])("%dmm テープ：用紙が少し小さくても、余白が付いても、シールの枚数だけのページになる（白いページを出さない）", async (tape) => {
    await screens.operate(screens.owner, `/labels/print?u=${ASSEMBLING}&set=both&tape=${tape}`, async (page) => {
      const pages = async () => (await page.pdf({ preferCSSPageSize: true })).toString("latin1").match(/\/Type\s*\/Page\b/g)?.length;
      expect(await pages()).toBe(2);
      for (const [height, margin] of [[tape - 0.4, 0], [tape - 1, 0], [tape, 1.1], [tape, 2]]) {
        const style = await page.addStyleTag({ content: `@page { size: 62mm ${height}mm !important; margin: ${margin}mm !important; }` });
        expect(await pages(), `用紙 ${height}mm・余白 ${margin}mm`).toBe(2);
        await style.evaluate((e) => (e as Element).remove());
      }
    });
  });
});

describe("お客様が、シールの QR から開くページ", () => {
  const guest = (path: string, contains: string[]) => screens.open(screens.visitor, path, { width: 390, contains });

  it("管理番号だけなら、製品シリアルの入力欄だけ。番号があってもなくても同じ（スマホの幅）", async () => {
    for (const path of ["/r/ZB-2609-0118", "/r/ZB-9999-9999"])
      expect(await guest(path, ["製品シリアル", "製品登録は準備中です"])).toEqual({ at: path, headings: ["製品のページ"], overflow: 0, problems: [] });
    // 画面に出さないだけでなく、届いた中身にも機種名を入れない
    const problems = await screens.operate(
      screens.visitor,
      "/r/ZB-2609-0118",
      async (page) => {
        await page.getByLabel("製品シリアル").waitFor();
        expect(await page.content()).not.toContain("RTX 5070");
      },
      { width: 390 },
    );
    expect(problems).toEqual([]);
  });

  it("本体の QR（製品シリアル入り）なら、搭載パーツと保証の残り日数が出る", async () => {
    const [u] = await query<{ s: string }>("SELECT product_serial AS s FROM core.units WHERE mgmt_no = 'ZB-2609-0118'");
    const path = `/r/ZB-2609-0118#k=${u.s}`;
    expect(await guest(path, ["ゲーミングPC RTX 5070 / Ryzen 7", "搭載パーツ", "残り ", "2028-03-22 まで", "製品登録済み"])).toMatchObject({ overflow: 0, problems: [] });
  });

  it("受付を始めると、本人確認のあと、注文番号で登録できる。個人情報の取り扱いも開ける（スマホの幅）", async () => {
    expect(await guest("/r/privacy", ["Zero-Craftは、ご注文および製品登録に際して", "ご注文の内容、配送の追跡番号", "ご注文の確認、制作状況および発送のご案内", "7. お問い合わせ窓口"])).toMatchObject({ headings: ["個人情報の取り扱いについて"], overflow: 0, problems: [] });
    const setOpen = (v: string) => withActor({ kind: "system" }, (c) => c.query(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'registration_open_date'`, [v]));
    await setOpen(`"${todayJst()}"`);
    const orderNo = "503-0000000-0000777";
    await withActor({ kind: "system" }, (c) => c.query(`INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty) VALUES ($1, 'ZB-G5070-R7-FBA', now() - interval '3 days', 1)`, [orderNo]));
    const [u] = await query<{ id: number; s: string }>("SELECT id, product_serial AS s FROM core.units WHERE mgmt_no = $1", [AT_FBA]);
    const path = `/r/${AT_FBA}#k=${u.s}`;
    try {
      expect(await guest(path, ["製品登録", "メールアドレス", "保証が180日延びます"])).toMatchObject({ overflow: 0, problems: [] });
      // メールは送れない環境なので、コードを確かめたあとの Cookie を入れる
      const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
      const token = await customerTokenForTest(o.id, u.id, "dummy.screen@example.com");
      const problems = await screens.operate(
        screens.visitor,
        path,
        async (page) => {
          await page.context().addCookies([{ name: "zb_customer", value: token, url: `${new URL(page.url()).origin}/r` }]);
          await page.reload({ waitUntil: "networkidle" });
          await page.getByLabel("Amazon の注文番号").fill("503-0000000-0000778");
          await page.getByRole("button", { name: "この製品を登録する" }).click();
          await page.getByText("登録を受け付けました").waitFor();
          await page.getByLabel("Amazon の注文番号").fill(orderNo);
          await page.getByRole("button", { name: "この製品を登録する" }).click();
          await page.getByText("製品登録済み").waitFor();
          await page.getByText("残り 5").waitFor(); // 1年と180日
        },
        { width: 390 },
      );
      expect(problems).toEqual([]);
    } finally {
      await setOpen("null");
    }
  });

  it("LINE の自動の案内は、例文を入れて承認すると保存される", { timeout: 60_000 }, async () => {
    expect(
      await screens.operate(screens.owner, "/settings/inbox", async (page) => {
        await page.getByRole("button", { name: "例文を入れる" }).click();
        await page.getByRole("button", { name: "この文を承認して保存" }).click();
        await page.getByText("この文を自動で返します").waitFor();
      }),
    ).toEqual([]);
    expect(await screens.operate(screens.owner, "/inbox?ch=line", (page) => page.getByText("LINE はまだつないでいません").waitFor())).toEqual([]);
  });

  it("注文番号が分からない方・古いシールの方は、申し込んで、社内で認めると登録される（スマホの幅）", async () => {
    const sys = (sql: string, params: unknown[] = []) => withActor({ kind: "system" }, (c) => c.query(sql, params));
    const [gift, old] = ["ZB-2703-0001", "ZB-2703-0002"];
    await sys(
      `INSERT INTO core.units (mgmt_no, sku_id, status, shipped_at, ship_destination, label_printed_at)
       SELECT n, k.id, 'at_fba', now() - interval '20 days', 'fba', now() - interval '21 days' FROM unnest($1::text[]) n, core.skus k WHERE k.code = 'ZB-G5070-R7'`,
      [[gift, old]],
    );
    await sys(`UPDATE core.units SET label_printed_serial = product_serial WHERE mgmt_no = $1`, [gift]);
    await sys(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'registration_open_date'`, [JSON.stringify(todayJst())]);
    try {
      const [u] = await query<{ id: number; s: string }>("SELECT id, product_serial AS s FROM core.units WHERE mgmt_no = $1", [gift]);
      const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
      const token = await customerTokenForTest(o.id, u.id, "dummy.gift@example.com");
      const phone = (path: string, act: (page: Page) => Promise<void>) =>
        screens.operate(
          screens.visitor,
          path,
          async (page) => {
            await page.context().addCookies([{ name: "zb_customer", value: token, url: `${new URL(page.url()).origin}/r` }]);
            await page.reload({ waitUntil: "networkidle" });
            await act(page);
          },
          { width: 390 },
        );
      const apply = async (page: Page) => {
        await page.getByRole("button", { name: "確かめてもらう" }).click();
        await page.getByText("申し込みを受けました").waitFor();
      };
      expect(
        await phone(`/r/${gift}#k=${u.s}`, async (page) => {
          await page.getByRole("button", { name: /^注文番号が分からない方/ }).click();
          await page.getByLabel("理由").selectOption("gift");
          await apply(page);
        }),
      ).toEqual([]);
      expect(
        await phone(`/r/${old}`, async (page) => {
          await page.getByText("シールに「S/N」がない方の製品登録").click();
          await apply(page);
        }),
      ).toEqual([]);
      // お問い合わせ：お客様が書く → 受信箱で承認して送る → お知らせのメールのリンク（製品シリアルなし）から返信が見える
      expect(
        await phone(`/r/${gift}#k=${u.s}`, async (page) => {
          await page.getByLabel("お問い合わせの内容").fill("ダミー：音が出ません。");
          await page.getByRole("button", { name: "送る", exact: true }).click();
          await page.getByText("お問い合わせを受けました").waitFor();
          await page.getByRole("list", { name: "これまでのやり取り" }).getByText("ダミー：音が出ません。").waitFor();
        }),
      ).toEqual([]);
      expect(
        await screens.operate(screens.owner, "/inbox?ch=page", async (page) => {
          await page.getByRole("textbox", { name: "返信" }).fill("ダミー：音量をご確認ください。");
          await page.getByRole("button", { name: "承認して送る" }).click();
          await page.getByRole("button", { name: "送る", exact: true }).click();
          await page.getByText("返信済み").first().waitFor();
        }),
      ).toEqual([]);
      expect(await phone(`/r/${gift}`, (page) => page.getByText("ダミー：音量をご確認ください。").waitFor())).toEqual([]);
      expect(
        await screens.operate(screens.owner, "/registrations", async (page) => {
          await page.getByText("dummy.gift@example.com").first().waitFor();
          for (let left = 2; left > 0; left--) {
            await page.getByLabel("または、確かめた発送日").first().fill(todayJst(new Date(Date.now() - 5 * 86_400_000)));
            await page.getByLabel(/^確かめたこと/).first().fill("ダミーの写真で確認");
            await page.getByRole("button", { name: "認める" }).first().click();
            await page.getByRole("button", { name: "認める" }).nth(left - 1).waitFor({ state: "detached" });
          }
          await page.getByText("確かめる申し込みはありません").waitFor();
        }),
      ).toEqual([]);
      // 登録した本人は、製品シリアルのない古いシールでも中身が見られる
      expect(await phone(`/r/${old}`, (page) => page.getByText("製品登録済み").waitFor())).toEqual([]);
      // 修理：お客様が申し込む → 社内で受付・到着・見積 → お客様が依頼する → 入金・修理・返送 → お客様のページに送り状番号が出る
      expect(
        await phone(`/r/${old}`, async (page) => {
          await page.getByLabel("症状").selectOption("電源が入らない");
          await page.getByLabel("くわしい様子").fill("ダミー：昨日から電源が入りません。");
          await page.getByRole("button", { name: "修理を申し込む" }).click();
          await page.getByText("お申し込みを受けました").waitFor();
        }),
      ).toEqual([]);
      const staffStep = (act: (card: Locator, page: Page) => Promise<void>) =>
        screens.operate(screens.owner, "/repairs", async (page) => act(page.locator("section").filter({ hasText: old }).first(), page));
      expect(
        await staffStep(async (card) => {
          await card.getByLabel("無償か有償かの見込み").selectOption("paid");
          await card.getByLabel("送り先と送り方の案内").fill("ダミーの送り先");
          await card.getByRole("button", { name: "受付を認める" }).click();
          await card.getByLabel("届いた本体の管理番号").fill(old);
          await card.getByRole("button", { name: "到着を記録する" }).click();
          await card.getByText("見積をお客様に出す").first().click();
          await card.getByLabel("金額（税込・円）").fill("11,000");
          await card.getByLabel("修理の内容・送料・振込先").fill("ダミー：電源の交換");
          await card.getByRole("button", { name: "見積をお客様に出す" }).click();
          await card.getByText("見積の返事・入金待ち").waitFor();
        }),
      ).toEqual([]);
      expect(
        await phone(`/r/${old}`, async (page) => {
          await page.getByLabel("お名前").fill("ダミー 太郎");
          await page.getByLabel("郵便番号").fill("0000000");
          await page.getByLabel(/^ご住所/).fill("ダミー県ダミー市1-2-3");
          await page.getByLabel("お電話番号").fill("00000000000");
          await page.getByRole("button", { name: "返送先を送る" }).click();
          await page.getByRole("region", { name: "返送先" }).getByText("ダミー県ダミー市1-2-3").waitFor();
          await page.getByRole("region", { name: "お見積もり" }).getByText("¥11,000").waitFor();
          await page.getByRole("button", { name: "この内容で修理を依頼する" }).click();
          await page.getByRole("button", { name: "はい" }).click();
          await page.getByText("お振り込みをお待ちしています").waitFor();
        }),
      ).toEqual([]);
      expect(
        await staffStep(async (card, page) => {
          await card.getByText("〒000-0000 ダミー県ダミー市1-2-3").waitFor();
          await card.getByRole("button", { name: "入金を確かめた" }).click();
          await card.getByRole("button", { name: "修理を始める" }).click();
          await card.getByLabel("直した内容").fill("ダミー：電源を交換しました。");
          await card.getByRole("button", { name: "修理が終わった" }).click();
          await card.getByLabel("検品した人").selectOption({ index: 1 });
          await card.getByLabel("運送会社").selectOption("yamato");
          await card.getByLabel("送り状番号").fill("0000-1111-2222");
          await card.getByRole("button", { name: "返送した" }).click();
          await page.getByText("ヤマト運輸 0000-1111-2222").waitFor();
        }),
      ).toEqual([]);
      expect(await phone(`/r/${old}`, (page) => page.getByText("ダミー：電源を交換しました。").waitFor())).toEqual([]);
      // 頼まれて個人情報を消すと、受信箱にもお客様のページにも残らない
      expect(
        await screens.operate(screens.owner, "/inbox?ch=page", async (page) => {
          await page.getByText("例外の操作").click();
          await page.getByRole("button", { name: "このお客様の個人情報を消す" }).click();
          await page.getByRole("button", { name: "消す", exact: true }).click();
          await page.getByText("お客様の求めで消しました").first().waitFor();
          await page.reload({ waitUntil: "networkidle" });
          await page.getByText("お客様の求めで消しました").first().waitFor();
          expect(await page.content()).not.toContain("dummy.gift@example.com");
        }),
      ).toEqual([]);
      expect(await phone(`/r/${old}`, (page) => page.getByLabel("製品シリアル").waitFor())).toEqual([]);
    } finally {
      await sys(`UPDATE core.settings SET value = 'null' WHERE key = 'registration_open_date'`);
      await screens.visitor.clearCookies();
    }
  });

  it("製品シリアルがちがえば、中身を出さずに入れ直しを案内する。ない番号でも同じ", async () => {
    for (const no of ["ZB-2609-0118", "ZB-9999-9999"]) {
      expect(await guest(`/r/${no}#k=7KQ2M9XH4RTA`, ["製品シリアルが合いません"])).toMatchObject({ overflow: 0, problems: [] });
    }
  });

  it("ほかの画面は、ログインに回る", async () => {
    expect(await screens.sentTo(screens.visitor, "/labels")).toMatch(/^\/login/);
  });
});

describe.concurrent("組立担当は、組立とシールを開ける", () => {
  it.each(FOR_ASSEMBLY)("$name", (s) => opens("assembler", s, s.phone ? 390 : 1280));
});

describe.concurrent("組立担当は、ほかの画面を開けず、組立に回る", () => {
  it.each(SCREENS)("$name", async (s) => {
    expect(await screens.sentTo(screens.assembler, pathOf(s))).toBe("/assembly");
  });
});

// 受信箱の先頭に会話が増えるので、シールの QR のページのテストのあとに流す
describe("お客様が、注文確定メールのリンクから開くページ", () => {
  const phone = (path: string, contains: string[]) => screens.open(screens.visitor, path, { width: 390, contains });
  it("鍵が合えば進み具合が出て、合わなければ何も出ない（スマホの幅）", async () => {
    const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
    const made = (await createDirectOrder(o.id, {
      orderNo: "LX-2001", orderedAt: new Date(), shipBy: null, skuId: (await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'"))[0].id, qty: 2, totalAmount: 399600, note: null,
    })) as { id: number };
    await confirmDirectOrder(o.id, made.id);
    const path = `/r/order#k=${await orderTokenForTest(o.id, made.id, "dummy.order@example.com")}`;
    expect(await phone(path, ["LX-2001", "（2台目）", "パーツの引き当て完了", "いまここ", "最終検査・梱包中"])).toMatchObject({ headings: ["ご注文の進み具合"], overflow: 0, problems: [] });
    // 注文のアドレスを確かめた方は、このページから問い合わせられる
    const [u] = await query<{ id: number }>("SELECT id FROM core.units WHERE mgmt_no = 'ZB-2609-0118'");
    const login = await customerTokenForTest(o.id, u.id, "dummy.order@example.com");
    const problems = await screens.operate(
      screens.visitor,
      path,
      async (page) => {
        await page.context().addCookies([{ name: "zb_customer", value: login, url: `${new URL(page.url()).origin}/r` }]);
        await page.reload({ waitUntil: "networkidle" });
        await page.getByLabel("お問い合わせの内容").fill("ダミー：いつ届きますか。");
        await page.getByRole("button", { name: "送る" }).click();
        await page.getByText("お問い合わせを受けました").waitFor();
        await page.context().clearCookies({ name: "zb_customer" });
      },
      { width: 390 },
    );
    expect(problems).toEqual([]);
    expect(await phone("/r/order#k=x", ["このリンクでは、ご注文を開けませんでした"])).toMatchObject({ overflow: 0, problems: [] });
  });

  it("発送したあと、届いた製品のシリアルを入れて確かめると、製品のページへ進める（スマホの幅）", async () => {
    const [o] = await query<{ id: number }>("SELECT id FROM core.users WHERE email = 'owner@zerobit.example'");
    const [sku] = await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5060-R5'");
    const { id } = (await createDirectOrder(o.id, { orderNo: "LX-2002", orderedAt: new Date(), shipBy: null, skuId: sku.id, qty: 1, totalAmount: 199800, note: null })) as { id: number };
    await confirmDirectOrder(o.id, id);
    const no = await startUnit(o.id, sku.id);
    const [{ serial }] = await query<{ serial: string }>("UPDATE core.units SET status = 'ready', assembled_at = now(), inspected_at = now() WHERE mgmt_no = $1 RETURNING product_serial AS serial", [no]);
    await linkUnit(o.id, id, no);
    await setOrderTracking(o.id, id, no, "1234-5678-9012");
    await updateFbmOrderInfo(o.id, id, { carrier: "yamato", note: null });
    expect(await markFbmShipped(o.id, id)).toMatchObject({ ok: true });
    const problems = await screens.operate(
      screens.visitor,
      `/r/order#k=${await orderTokenForTest(o.id, id, "dummy.order2@example.com")}`,
      async (page) => {
        await page.getByText("届いた製品の確認").waitFor();
        const html = await page.content();
        expect(html).not.toContain(serial);
        expect(html).not.toContain(no);
        await page.getByLabel("製品シリアル").fill("222222222222");
        await page.getByRole("button", { name: "確かめる" }).click();
        await page.getByText("製品のシリアルと合いませんでした").waitFor();
        await page.getByLabel("製品シリアル").fill(serial.toLowerCase());
        await page.getByRole("button", { name: "確かめる" }).click();
        await page.getByRole("link", { name: "製品のページを開く" }).click();
        await page.waitForURL(`**/r/${no}**`);
        await page.getByText("保証").first().waitFor();
      },
      { width: 390 },
    );
    expect(problems).toEqual([]);
  });
});
