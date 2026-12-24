// 主な画面を、ダミーデータ（db/seeds）を入れた DB で開くだけのテスト。
//   代表：エラーにならず、決まった見出しが出て、PC の幅で横にはみ出さない
//   組立担当：組立とシールだけを開ける。ほかの画面は開けず、組立に回る。スマホで使う組立は、スマホの幅で開く（シールは事務所の PC で刷る）
// 画面を足したら、SCREENS に足す。落ちたときに名前で分かるよう、1画面を1件にする
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPool, query } from "@/lib/db";
import { createDraftFromMail } from "@/lib/purchase-drafts";
import { dosparaMail } from "@/test/mail-fixtures";
import { startScreens, type Screens } from "./start";

const ASSEMBLING = "ZB-2610-0045";
const AT_FBA = "ZB-2609-0119";
const FBM_ORDER = "503-0000000-0000101";
const DRAFT_ORDER = "EC0000000901";

type Screen = {
  name: string;
  /** {…} は、beforeAll で調べた id に置き換える */
  path: string;
  heading: string | RegExp;
  /** 見出し（h1）がなく、管理番号を大きく出す画面 */
  noHeading?: true;
  /** 組立担当がスマホで使う画面 */
  phone?: true;
};

// ホーム（/）は home.screen.ts で開く
const SCREENS: Screen[] = [
  { name: "ToDo", path: "/todo", heading: "ToDo" },
  { name: "仕入れの一覧", path: "/purchases", heading: "仕入れ・入荷" },
  { name: "仕入れの詳細", path: "/purchases/{purchase}", heading: "ドスパラ" },
  { name: "仕入れの下書きの一覧", path: "/purchases/drafts", heading: "メールから仕入れの下書き" },
  { name: "仕入れの下書き", path: "/purchases/drafts/{draft}", heading: `下書き：${DRAFT_ORDER}` },
  { name: "輸入", path: "/imports", heading: "輸入（代行業者の買い付けと前払い）" },
  { name: "検品", path: "/inspection", heading: "検品" },
  { name: "検品の個体", path: `/inspection/${AT_FBA}`, heading: AT_FBA, noHeading: true },
  { name: "個体トレース", path: "/trace", heading: "個体トレース" },
  { name: "個体の履歴", path: `/trace/${AT_FBA}`, heading: "個体の履歴" },
  { name: "FBA", path: "/fba", heading: "FBA" },
  { name: "自社出荷", path: "/fbm", heading: "自社出荷（Amazon）" },
  { name: "自社出荷の注文", path: "/fbm/{order}", heading: FBM_ORDER },
  { name: "売上", path: "/sales", heading: "売上サマリー" },
  { name: "会計：売上・入金", path: "/finance", heading: "売上・入金（Amazon）" },
  { name: "会計：在庫の評価", path: "/finance/inventory", heading: "在庫の評価（棚卸）" },
  { name: "会計：機種ごとの粗利", path: "/finance/profit", heading: "機種ごとの粗利（Amazon）" },
  { name: "広告の運用", path: "/ads", heading: "広告の運用" },
  { name: "新しい広告", path: "/ads/new", heading: /^新しい広告/ },
  { name: "出品台帳", path: "/listing", heading: "シリーズ" },
  { name: "受信箱", path: "/inbox", heading: "受信箱" },
  { name: "自社用の部品", path: "/internal", heading: "自社用の部品と機器" },
  { name: "書類", path: "/documents", heading: "書類" },
  { name: "設定", path: "/settings", heading: "設定" },
];

const FOR_ASSEMBLY: Screen[] = [
  { name: "組立", path: "/assembly", heading: "組立", phone: true },
  { name: "組立の個体", path: `/assembly/${ASSEMBLING}`, heading: ASSEMBLING, noHeading: true, phone: true },
  { name: "管理番号シール", path: "/labels", heading: "管理番号シール" },
  { name: "シールの印刷", path: `/labels/print?u=${ASSEMBLING}&copies=2`, heading: "シールを印刷" },
];

let screens: Screens;
const ids: Record<string, number> = {};
const pathOf = (s: Screen) => s.path.replace(/\{(\w+)\}/, (_, key: string) => String(ids[key]));

const opens = async (who: "owner" | "assembler", s: Screen, width: number) => {
  const path = pathOf(s);
  expect(await screens.open(screens[who], path, { width, title: s.noHeading && String(s.heading) })).toEqual({
    at: path,
    headings: [typeof s.heading === "string" ? s.heading : expect.stringMatching(s.heading)],
    overflow: 0,
    problems: [],
  });
};

beforeAll(async () => {
  const idOf = async (sql: string, value: string) => (await query<{ id: number }>(sql, [value]))[0].id;
  ids.purchase = await idOf("SELECT p.id FROM core.purchases p JOIN core.suppliers s ON s.id = p.supplier_id WHERE s.name = $1 ORDER BY p.id LIMIT 1", "ドスパラ");
  ids.order = await idOf("SELECT id FROM core.orders WHERE external_order_no = $1", FBM_ORDER);
  // 下書きは db/seeds にないので、作り物の注文確認メールから作る
  const owner = await idOf("SELECT id FROM core.users WHERE email = $1", "owner@zerobit.example");
  const draft = await createDraftFromMail(owner, dosparaMail({ orderNo: DRAFT_ORDER }));
  if (!draft.ok) throw new Error(draft.message);
  ids.draft = draft.id;
  screens = await startScreens();
});

afterAll(async () => {
  await getPool().end();
  await screens?.stop();
});

describe.concurrent("代表は、主な画面を開ける（PC の幅）", () => {
  it.each([...SCREENS, ...FOR_ASSEMBLY])("$name", (s) => opens("owner", s, 1280));
});

describe.concurrent("組立担当は、組立とシールを開ける", () => {
  it.each(FOR_ASSEMBLY)("$name", (s) => opens("assembler", s, s.phone ? 390 : 1280));
});

describe.concurrent("組立担当は、ほかの画面を開けず、組立に回る", () => {
  it.each(SCREENS)("$name", async (s) => {
    expect(await screens.sentTo(screens.assembler, pathOf(s))).toBe("/assembly");
  });
});
