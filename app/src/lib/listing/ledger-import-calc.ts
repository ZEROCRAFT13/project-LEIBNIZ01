// 「ゲーミングPC出品台帳」のバックアップ（JSON。台帳の「設定 → バックアップを保存」）を読んで、取り込む形にそろえる。
// DB を使わないので、そのままテストできる。
//   ・台帳の ID をそのまま key にする（ルール・画像の割り当ての中の参照も key のまま）
//   ・金額は円の整数にする（端数は四捨五入して、何件あったか知らせる）。形のちがう値は取り込まず、知らせる
//   ・取り込まないもの：在庫ファイルのテンプレート（書き出しのときに読み込み直す）、写真（画像を作るときに上げ直す）、書き出しの履歴

export type PartCategory = "cpu" | "gpu" | "motherboard" | "memory" | "ssd" | "psu" | "cooler" | "case" | "fan" | "os" | "other";

export type LedgerSettings = {
  taxMode: "ex" | "in";
  costIn: "ex" | "in";
  taxRate: number;
  feeRate: number;
  feeTax: boolean;
  targetMargin: number;
  minMargin: number;
  roundUnit: number;
  roundEnding: number;
  jumpPct: number;
  titleLimit: number;
  bulletLimit: number;
  highlightLimit: number;
  bodyLimit: number;
  bodyBreak: "br" | "keep" | "space";
  brand: string;
  imageBaseUrl: string;
  costLines: { key: string; name: string; type: "fixed" | "pct"; value: number; notax: boolean }[];
  strings: Record<string, string>;
  columnRules: { key: string; field: string; tpl: string; kind: string; scope: string }[];
  imageShared: Record<string, unknown>;
};

export type LedgerCategory = { key: string; name: string; partCategory: PartCategory; maxQty: number; slots: number; sumQty: boolean; inList: boolean; sortOrder: number };

export type LedgerPart = {
  key: string;
  categoryKey: string;
  name: string;
  titleText: string;
  amazonText: string;
  descText: string;
  code: string;
  codeAuto: boolean;
  estCost: number | null;
  attrs: Record<string, string>;
  image: Record<string, unknown>;
  sortOrder: number;
};

export type LedgerRule = { key: string; conds: { axis: string; parts: string[] }[]; type: "slot" | "cost" | "exclude"; slot: string | null; part: string | null; qty: number | null; label: string; amount: number };

export type LedgerChild = {
  key: string;
  sku: string;
  skuAuto: boolean;
  asin: string | null;
  live: boolean;
  enabled: boolean;
  price: number | null;
  amazonPrice: number | null;
  adj: number;
  feat: string;
  ackLoss: number | null;
  ackJump: number | null;
  last: Record<string, unknown> | null;
  overrides: { fx: Record<string, string>; fq: Record<string, number> };
  sel: { axisKey: string; partKey: string; qty: number }[];
  sortOrder: number;
};

export type LedgerSeries = {
  key: string;
  name: string;
  code: string;
  codeAuto: boolean;
  parentSku: string;
  parentSkuAuto: boolean;
  parentLive: boolean;
  productType: string;
  variationTheme: string;
  warranty: string;
  defaultQty: number | null;
  extraCost: number;
  titleTpl: string;
  parentTitleTpl: string;
  skuTpl: string;
  dropParentSkus: string;
  vars: { k: string; v: string }[];
  rules: LedgerRule[];
  descr: Record<string, unknown>;
  images: Record<string, unknown>;
  imageGen: Record<string, unknown>;
  axes: { key: string; name: string; categoryKey: string; columnField: string; colTpl: string; unitTpl: string; sortOrder: number }[];
  fixed: { slotKey: string; partKey: string; qty: number }[];
  children: LedgerChild[];
  sortOrder: number;
};

export type LedgerImport = { version: number | null; settings: LedgerSettings; categories: LedgerCategory[]; parts: LedgerPart[]; series: LedgerSeries[]; notes: string[] };

export type ParseResult = { ok: true; data: LedgerImport } | { ok: false; message: string };

const KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;
const SKU_RE = /^[!-~]{0,40}$/;
const LIMITS = { parts: 5000, series: 300, axes: 12, children: 30000, json: 200_000 };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): string => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "").slice(0, max);
const numOf = (v: unknown): number | null => {
  if (v === "" || v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const n = Number(String(v).normalize("NFKC").replace(/[,\s¥円]/g, ""));
  return Number.isFinite(n) ? n : null;
};
const between = (v: unknown, lo: number, hi: number, def: number): number => {
  const n = numOf(v);
  return n === null || n < lo || n > hi ? def : n;
};

/** 台帳の種類 → 部品マスタの種類。台帳の初期の種類は ID で、自分で足した種類は名前で決める */
export function partCategoryOf(key: string, name: string): PartCategory {
  const byKey: Record<string, PartCategory> = { case: "case", gpu: "gpu", ssd: "ssd", cpu: "cpu", ram: "memory", mb: "motherboard", psu: "psu", cooler: "cooler", fan: "fan", os: "os" };
  if (byKey[key]) return byKey[key];
  const n = name.normalize("NFKC");
  if (/クーラー|cooler/i.test(n)) return "cooler";
  if (/ファン|fan/i.test(n)) return "fan";
  if (/CPU|プロセッサ/i.test(n)) return "cpu";
  if (/グラ|GPU|ビデオ/i.test(n)) return "gpu";
  if (/メモリ|RAM/i.test(n)) return "memory";
  if (/SSD|HDD|ストレージ/i.test(n)) return "ssd";
  if (/マザー|motherboard/i.test(n)) return "motherboard";
  if (/電源|PSU/i.test(n)) return "psu";
  if (/ケース/.test(n)) return "case";
  if (/^OS$|オペレーティング|Windows/i.test(n)) return "os";
  return "other";
}

/** jsonb にそのまま入れる値（オブジェクトで、大きすぎないもの）。だめなら空にして知らせる */
function smallObj(v: unknown, what: string, notes: string[]): Obj {
  if (v == null) return {};
  if (!isObj(v)) {
    notes.push(`${what}の形がちがうので、取り込みませんでした。`);
    return {};
  }
  const t = JSON.stringify(v);
  if (t.length > LIMITS.json) {
    notes.push(`${what}が大きすぎる（${Math.round(t.length / 1000)}KB）ので、取り込みませんでした。`);
    return {};
  }
  return JSON.parse(t) as Obj;
}

/** 円の整数にする。端数があれば数える */
function yen(v: unknown, counter: { n: number }): number | null {
  const n = numOf(v);
  if (n === null) return null;
  if (!Number.isInteger(n)) counter.n += 1;
  return Math.round(n);
}

export function parseLedgerBackup(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: "JSON として読めません。台帳の「設定 → バックアップを保存（JSON）」で保存したファイルを選んでください。" };
  }
  if (!isObj(raw) || !isObj(raw.settings) || !Array.isArray(raw.parts) || !Array.isArray(raw.series) || !Array.isArray(raw.categories)) {
    return { ok: false, message: "出品台帳のバックアップではありません（設定・パーツ・シリーズが見つかりません）。" };
  }
  if (raw.sample === true) return { ok: false, message: "台帳がサンプルデータのままです。自社のデータにしてからバックアップしてください。" };
  if (raw.parts.length > LIMITS.parts || raw.series.length > LIMITS.series) return { ok: false, message: "パーツかシリーズの数が多すぎます。" };
  const notes: string[] = [];
  const frac = { n: 0 };

  // ---------- 設定 ----------
  const st = raw.settings;
  const rounding = isObj(st.rounding) ? st.rounding : {};
  const roundUnit = Math.round(between(rounding.unit, 1, 100000, 1000));
  let roundEnding = Math.round(between(rounding.ending, 0, 99999, 0));
  if (roundEnding >= roundUnit && roundUnit !== 1) {
    notes.push("売価の丸め（末尾）が単位以上だったので、末尾を 0 にしました。");
    roundEnding = 0;
  }
  if (roundUnit === 1) roundEnding = 0;
  const taxMode = st.taxMode === "in" ? "in" : "ex";
  const costLines: LedgerSettings["costLines"] = [];
  for (const [i, l] of (Array.isArray(st.costLines) ? st.costLines : []).entries()) {
    if (!isObj(l)) continue;
    const type = l.type === "pct" ? "pct" : "fixed";
    const v = numOf(l.value) ?? 0;
    costLines.push({
      key: typeof l.id === "string" && KEY_RE.test(l.id) ? l.id : `l${i + 1}`,
      name: str(l.name, 60),
      type,
      value: type === "pct" ? Math.min(100, Math.max(0, Math.round(v * 100) / 100)) : (yen(v, frac) ?? 0),
      notax: l.notax === true,
    });
  }
  const strings: Record<string, string> = {};
  if (isObj(raw.strings)) for (const k of ["create", "update", "del", "parent", "child", "rel"]) strings[k] = str(raw.strings[k], 60);
  const columnRules: LedgerSettings["columnRules"] = [];
  for (const [i, r] of (Array.isArray(raw.rules) ? raw.rules : []).entries()) {
    if (!isObj(r) || typeof r.field !== "string" || !r.field) continue;
    columnRules.push({
      key: typeof r.id === "string" && KEY_RE.test(r.id) ? r.id : `u${i + 1}`,
      field: str(r.field, 300),
      tpl: str(r.tpl, 1000),
      kind: str(r.kind, 20) || "attr",
      scope: ["both", "child", "parent"].includes(String(r.scope)) ? String(r.scope) : "both",
    });
  }
  const settings: LedgerSettings = {
    taxMode,
    costIn: st.costIn === "in" || st.costIn === "ex" ? st.costIn : taxMode,
    taxRate: between(st.taxRate, 0, 30, 10),
    feeRate: between(st.feeRate, 0, 50, 8),
    feeTax: st.feeTax !== false,
    targetMargin: between(st.targetMargin, -50, 90, 10),
    minMargin: between(st.minMargin, -50, 90, 5),
    roundUnit,
    roundEnding,
    jumpPct: between(st.jumpPct, 0, 1000, 30),
    titleLimit: Math.round(between(st.titleLimit, 0, 1000, 75)),
    bulletLimit: Math.round(between(st.bulletLimit, 0, 5000, 500)),
    highlightLimit: Math.round(between(st.highlightLimit, 0, 5000, 125)),
    bodyLimit: Math.round(between(st.bodyLimit, 0, 20000, 2000)),
    bodyBreak: st.bodyBreak === "keep" || st.bodyBreak === "space" ? st.bodyBreak : "br",
    brand: str(st.brand, 100),
    imageBaseUrl: str(st.imageBaseUrl, 300),
    costLines,
    strings,
    columnRules,
    imageShared: smallObj({ gen: isObj(st.gen) ? st.gen : undefined, logo: isObj(st.logo) ? st.logo : undefined }, "画像の共通の設定", notes),
  };
  if (isObj(st.media) && Object.keys(st.media).length > 0) notes.push("台帳に読み込んだ写真は取り込んでいません（画像を作るところで上げ直します）。");

  // ---------- 部品の種類 ----------
  const categories: LedgerCategory[] = [];
  for (const [i, c] of raw.categories.entries()) {
    if (!isObj(c) || typeof c.id !== "string" || !KEY_RE.test(c.id)) {
      notes.push(`${i + 1}番目の部品の種類は ID の形がちがうので、取り込みませんでした。`);
      continue;
    }
    const name = str(c.name, 40).trim() || c.id;
    categories.push({
      key: c.id,
      name,
      partCategory: partCategoryOf(c.id, name),
      maxQty: Math.round(between(c.maxQty, 1, 9, 1)),
      slots: Math.round(between(c.slots, 1, 4, 1)),
      sumQty: c.sumQty === true,
      inList: c.inList !== false,
      sortOrder: i,
    });
  }
  const catByKey = new Map(categories.map((c) => [c.key, c]));

  // ---------- 出品用の部品 ----------
  const parts: LedgerPart[] = [];
  const noCost: string[] = [];
  for (const [i, p] of raw.parts.entries()) {
    if (!isObj(p) || typeof p.id !== "string" || !KEY_RE.test(p.id) || typeof p.cat !== "string" || !catByKey.has(p.cat)) {
      notes.push(`${i + 1}番目のパーツは ID か種類がちがうので、取り込みませんでした。`);
      continue;
    }
    const name = str(p.name, 100).trim();
    if (!name) {
      notes.push(`${i + 1}番目のパーツは名前が空なので、取り込みませんでした。`);
      continue;
    }
    const code = str(p.code, 30).normalize("NFKC").trim();
    const cost = yen(p.cost, frac);
    if (cost === null || cost < 0) noCost.push(name);
    const attrs: Record<string, string> = {};
    if (isObj(p.attrs)) for (const [k, v] of Object.entries(p.attrs).slice(0, 30)) if (k.length <= 40) attrs[k] = str(v, 100);
    parts.push({
      key: p.id,
      categoryKey: p.cat,
      name,
      titleText: str(p.title, 100),
      amazonText: str(p.amazon, 200),
      descText: str(p.desc, 300),
      code: /^[A-Za-z0-9_.-]{0,30}$/.test(code) ? code : "",
      codeAuto: p.codeAuto != null || !code,
      estCost: cost !== null && cost >= 0 ? cost : null,
      attrs,
      image: smallObj(p.gen, `パーツ「${name}」の画像の情報`, notes),
      sortOrder: i,
    });
  }
  if (noCost.length > 0) notes.push(`見込みの仕入単価が入っていないパーツが ${noCost.length} 件あります（${noCost.slice(0, 5).join("、")}${noCost.length > 5 ? " ほか" : ""}）。`);
  const partByKey = new Map(parts.map((p) => [p.key, p]));

  // ---------- シリーズ ----------
  const series: LedgerSeries[] = [];
  let totalChildren = 0;
  let badSku = 0;
  let badPrice = 0;
  let droppedSel = 0;
  for (const [si, s] of raw.series.entries()) {
    if (!isObj(s) || typeof s.id !== "string" || !KEY_RE.test(s.id)) {
      notes.push(`${si + 1}番目のシリーズは ID の形がちがうので、取り込みませんでした。`);
      continue;
    }
    const name = str(s.name, 100).trim() || `シリーズ${si + 1}`;
    const axes: LedgerSeries["axes"] = [];
    const axisNames = new Set<string>();
    for (const [ai, a] of (Array.isArray(s.axes) ? s.axes : []).slice(0, LIMITS.axes).entries()) {
      if (!isObj(a) || typeof a.id !== "string" || !KEY_RE.test(a.id) || typeof a.cat !== "string" || !catByKey.has(a.cat)) {
        notes.push(`「${name}」の${ai + 1}番目のバリエーション項目は ID か種類がちがうので、取り込みませんでした。`);
        continue;
      }
      const an = str(a.name, 40).trim() || catByKey.get(a.cat)!.name;
      if (axisNames.has(an)) {
        notes.push(`「${name}」のバリエーション項目「${an}」が2つあるので、2つ目を取り込みませんでした。`);
        continue;
      }
      axisNames.add(an);
      axes.push({ key: a.id, name: an, categoryKey: a.cat, columnField: str(a.column, 300), colTpl: str(a.colTpl, 300), unitTpl: str(a.unitTpl, 300), sortOrder: ai });
    }
    const axisByKey = new Map(axes.map((a) => [a.key, a]));
    // 固定の部品：{枠: 部品}。枠の種類と部品の種類が同じものだけ
    const fixed: LedgerSeries["fixed"] = [];
    const fx = isObj(s.fixed) ? s.fixed : {};
    const fxq = isObj(s.fixedQty) ? s.fixedQty : {};
    for (const [slotKey, partKey] of Object.entries(fx)) {
      if (typeof partKey !== "string" || !partKey) continue;
      const catKey = slotKey.split("~")[0];
      const part = partByKey.get(partKey);
      if (!/^[A-Za-z0-9_-]{1,40}(~[2-4])?$/.test(slotKey) || !part || part.categoryKey !== catKey) {
        notes.push(`「${name}」の固定の部品（${slotKey}）は、部品が見つからないか種類がちがうので、取り込みませんでした。`);
        continue;
      }
      fixed.push({ slotKey, partKey, qty: Math.round(between(fxq[slotKey], 1, catByKey.get(catKey)?.maxQty ?? 1, 1)) });
    }
    // ルール（中の参照は key のまま。なくなった項目・部品は外す）
    const rules: LedgerRule[] = [];
    for (const [ri, r] of (Array.isArray(s.rules) ? s.rules : []).entries()) {
      if (!isObj(r) || !Array.isArray(r.conds)) continue;
      const conds = r.conds
        .filter(isObj)
        .map((c) => ({ axis: String(c.axis ?? ""), parts: (Array.isArray(c.parts) ? c.parts : []).map(String).filter((k) => partByKey.has(k)) }))
        .filter((c) => axisByKey.has(c.axis) && c.parts.length > 0);
      const type = r.type === "slot" || r.type === "cost" || r.type === "exclude" ? r.type : null;
      if (!type || conds.length === 0) {
        notes.push(`「${name}」の${ri + 1}番目のルールは条件か種類が読めないので、取り込みませんでした。`);
        continue;
      }
      if (type === "slot" && (typeof r.part !== "string" || !partByKey.has(r.part) || typeof r.cat !== "string")) {
        notes.push(`「${name}」の${ri + 1}番目のルール（部品の差し替え）は部品が見つからないので、取り込みませんでした。`);
        continue;
      }
      rules.push({
        key: typeof r.id === "string" && KEY_RE.test(r.id) ? r.id : `r${ri + 1}`,
        conds,
        type,
        slot: type === "slot" ? String(r.cat) : null,
        part: type === "slot" ? String(r.part) : null,
        qty: type === "slot" && r.qty != null ? Math.round(between(r.qty, 1, 9, 1)) : null,
        label: str(r.label, 60),
        amount: type === "cost" ? (yen(r.amount, frac) ?? 0) : 0,
      });
    }
    // 子の構成
    const children: LedgerChild[] = [];
    const kids = Array.isArray(s.children) ? s.children : [];
    totalChildren += kids.length;
    if (totalChildren > LIMITS.children) return { ok: false, message: "子の構成の数が多すぎます。" };
    const childKeys = new Set<string>();
    for (const [ci, c] of kids.entries()) {
      if (!isObj(c) || typeof c.id !== "string" || !KEY_RE.test(c.id) || childKeys.has(c.id)) continue;
      childKeys.add(c.id);
      const selObj = isObj(c.sel) ? c.sel : {};
      const qObj = isObj(c.q) ? c.q : {};
      const sel: LedgerChild["sel"] = [];
      for (const a of axes) {
        const pk = selObj[a.key];
        if (typeof pk !== "string" || !pk) continue;
        const part = partByKey.get(pk);
        if (!part || part.categoryKey !== a.categoryKey) {
          droppedSel += 1;
          continue;
        }
        sel.push({ axisKey: a.key, partKey: pk, qty: Math.round(between(qObj[a.key], 1, catByKey.get(a.categoryKey)?.maxQty ?? 1, 1)) });
      }
      const fxo: Record<string, string> = {};
      const fqo: Record<string, number> = {};
      if (isObj(c.fx)) for (const [k, v] of Object.entries(c.fx)) if (typeof v === "string" && (v === "-" || partByKey.has(v))) fxo[k] = v;
      if (isObj(c.fq)) for (const [k, v] of Object.entries(c.fq)) fqo[k] = Math.round(between(v, 1, 9, 1));
      let sku = str(c.sku, 100).trim();
      if (!SKU_RE.test(sku)) {
        badSku += 1;
        sku = "";
      }
      let price = yen(c.price, frac);
      if (price !== null && price <= 0) {
        badPrice += 1;
        price = null;
      }
      const asin = typeof c.asin === "string" && /^[A-Z0-9]{10}$/.test(c.asin.trim()) ? c.asin.trim() : null;
      const amazonPrice = yen(c.amazonPrice, frac);
      children.push({
        key: c.id,
        sku,
        skuAuto: c.skuAuto !== false && !c.live,
        asin,
        live: c.live === true,
        enabled: c.enabled !== false,
        price,
        amazonPrice: amazonPrice !== null && amazonPrice >= 0 ? amazonPrice : null,
        adj: yen(c.adj, frac) ?? 0,
        feat: str(c.feat, 2000),
        ackLoss: yen(c.ackLoss, frac),
        ackJump: yen(c.ackJump, frac),
        last: isObj(c.last) ? smallObj(c.last, "前回の書き出しの要約", notes) : null,
        overrides: { fx: fxo, fq: fqo },
        sel,
        sortOrder: ci,
      });
    }
    const defaultQty = numOf(s.defaultQty);
    const parentSku = str(s.parentSku, 100).trim();
    series.push({
      key: s.id,
      name,
      code: /^[A-Za-z0-9_-]{0,30}$/.test(str(s.code, 30)) ? str(s.code, 30) : "",
      codeAuto: s.codeAuto != null || !s.code,
      parentSku: SKU_RE.test(parentSku) ? parentSku : "",
      parentSkuAuto: s.parentSkuAuto !== false && !s.parentLive,
      parentLive: s.parentLive === true,
      productType: str(s.productType, 100),
      variationTheme: str(s.variationTheme, 200),
      warranty: str(s.warranty, 40),
      defaultQty: defaultQty !== null && defaultQty >= 0 && defaultQty <= 999 ? Math.round(defaultQty) : null,
      extraCost: yen(s.extraCost, frac) ?? 0,
      titleTpl: str(s.titleTpl, 1000),
      parentTitleTpl: str(s.parentTitleTpl, 1000),
      skuTpl: str(s.skuTpl, 300),
      dropParentSkus: str(s.dropParentSkus, 1000),
      vars: (Array.isArray(s.vars) ? s.vars : []).filter(isObj).slice(0, 50).map((v) => ({ k: str(v.k, 40), v: str(v.v, 300) })),
      rules,
      descr: smallObj(s.desc, `「${name}」の説明文の型`, notes),
      images: smallObj(s.images, `「${name}」の画像の割り当て`, notes),
      imageGen: smallObj(s.gen, `「${name}」の画像を作る設定`, notes),
      axes,
      fixed,
      children,
      sortOrder: si,
    });
  }
  if (badSku > 0) notes.push(`形のちがう SKU（全角・空白・41文字以上）が ${badSku} 件あったので、空にしました（型から作り直します）。`);
  if (badPrice > 0) notes.push(`0円以下の売価が ${badPrice} 件あったので、空にしました。`);
  if (droppedSel > 0) notes.push(`子の構成のバリエーション項目の値で、部品が見つからないか種類がちがうものが ${droppedSel} 件あったので、外しました。`);
  if (frac.n > 0) notes.push(`円の端数が ${frac.n} 件あったので、四捨五入しました。`);
  return { ok: true, data: { version: typeof raw.v === "number" ? raw.v : null, settings, categories, parts, series, notes } };
}
