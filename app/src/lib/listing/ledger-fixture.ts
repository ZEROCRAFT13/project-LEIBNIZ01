// テスト用の台帳のバックアップ（すべて作ったダミー。台帳の「サンプルデータ」と同じ形）
export function ledgerBackup(over: { seriesName?: string; extraChild?: boolean; dropChild?: string; prefix?: string } = {}) {
  const x = over.prefix ?? "t";
  const P = (id: string, cat: string, name: string, cost: number | string | null, code = "") => ({ id: `${x}${id}`, cat, name, title: name, amazon: name, code, cost, attrs: {} });
  const parts = [
    P("bk", "case", "ブラック", 6800, "BK"),
    P("g60", "gpu", "RTX 5060", 46000, "5060"),
    P("g70", "gpu", "RTX 5070", 88000.4, "5070"),
    P("c57", "cpu", "Ryzen 7 5700X", 21000, "R75700X"),
    P("r16", "ram", "DDR4 16GB", 6500, "16"),
    P("s1", "ssd", "1TB NVMe", 9800, "1T"),
    P("mb", "mb", "B550", 11000, "B550"),
    P("os", "os", "Windows 11 Home", null, "W11H"),
    P("fan", "fan", "120mm ファン", 900, "F12"),
  ];
  const axes = [
    { id: `${x}aC`, name: "ケース", cat: "case", column: "" },
    { id: `${x}aG`, name: "グラボ", cat: "gpu", column: "graphics_coprocessor#1.value" },
    { id: `${x}aP`, name: "CPU", cat: "cpu", column: "" },
    { id: `${x}aR`, name: "メモリ", cat: "ram", column: "" },
    { id: `${x}aS`, name: "SSD", cat: "ssd", column: "" },
  ];
  const child = (id: string, gpu: string, extra: Record<string, unknown> = {}) => ({
    id: `${x}${id}`,
    sel: { [`${x}aC`]: `${x}bk`, [`${x}aG`]: `${x}${gpu}`, [`${x}aP`]: `${x}c57`, [`${x}aR`]: `${x}r16`, [`${x}aS`]: `${x}s1` },
    q: { [`${x}aR`]: 2 },
    sku: `DM${x.toUpperCase()}-${id.toUpperCase()}`,
    asin: "",
    live: false,
    enabled: true,
    price: 199800,
    adj: 0,
    last: null,
    ...extra,
  });
  const children = [
    child("k1", "g60", { live: true, asin: "B0DUMMY001", last: { price: 189800, title: "abc" } }),
    child("k2", "g70", { price: 249800.5 }),
    child("k3", "g70", { sku: "全角ＳＫＵ", price: 0, enabled: false }),
    ...(over.extraChild ? [child("k4", "g60", { price: 205800 })] : []),
  ].filter((c) => c.id !== `${x}${over.dropChild}`);
  return {
    v: 8,
    sample: false,
    settings: {
      brand: "DUMMY PC",
      taxMode: "ex",
      taxRate: 10,
      feeRate: 8,
      feeTax: true,
      targetMargin: 12,
      minMargin: 5,
      rounding: { unit: 1000, ending: 800 },
      jumpPct: 30,
      titleLimit: 75,
      costLines: [
        { id: `${x}l1`, name: "組立・検品", type: "fixed", value: 3000 },
        { id: `${x}l2`, name: "広告費", type: "pct", value: 3 },
      ],
      media: { m1: "data:image/png;base64,AAAA" },
    },
    strings: { create: "Update", update: "PartialUpdate", del: "Delete", parent: "parent", child: "child", rel: "variation" },
    categories: [
      { id: "case", name: "ケース" },
      { id: "gpu", name: "グラボ" },
      { id: "ssd", name: "SSD" },
      { id: "cpu", name: "CPU" },
      { id: "ram", name: "メモリ", maxQty: 4, sumQty: true },
      { id: "mb", name: "マザーボード" },
      { id: "os", name: "OS", inList: false },
      { id: "fan", name: "ケースファン", slots: 2, maxQty: 9 },
      { id: `${x}cust`, name: "Wi-Fiカード" },
    ],
    parts,
    series: [
      {
        id: `${x}s1`,
        name: over.seriesName ?? "ダミーシリーズ",
        code: "DM",
        parentSku: `DM${x.toUpperCase()}-PARENT`,
        parentLive: true,
        productType: "PERSONAL_COMPUTER",
        variationTheme: "GRAPHICS_COPROCESSOR",
        warranty: "2年",
        defaultQty: 5,
        extraCost: 0,
        vars: [],
        axes,
        fixed: { mb: `${x}mb`, os: `${x}os`, fan: `${x}fan`, "fan~2": `${x}fan`, psu: `${x}nothing` },
        fixedQty: { fan: 3 },
        rules: [
          { id: `${x}r1`, conds: [{ axis: `${x}aG`, parts: [`${x}g70`] }], type: "cost", label: "大型クーラー", amount: 2500 },
          { id: `${x}r2`, conds: [{ axis: `${x}aG`, parts: [`${x}gone`] }], type: "exclude" },
        ],
        titleTpl: "ゲーミングPC {シリーズ} {CPU} {グラボ}",
        parentTitleTpl: "ゲーミングPC {シリーズ}",
        skuTpl: "{シリーズコード}-{グラボ.code}",
        images: { by: [`${x}aC`], sets: {}, common: {} },
        desc: { bullets: ["【特長】{特長}"], highlight: "", body: "" },
        children,
      },
    ],
    rules: [{ id: `${x}u1`, field: "item_name#1.value", tpl: "{title}", kind: "title", scope: "both" }],
    tpl: { columns: [{ field: "x" }] },
    history: [],
  };
}
