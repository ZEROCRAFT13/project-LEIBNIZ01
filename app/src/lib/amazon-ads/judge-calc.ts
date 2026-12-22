// 広告の判定の基準（広告運用 追加設計書 4章・14章。仕様書 F14）。DB を使わない。
//   ・要るクリック数 N ＝ 3 ÷ 成約率（注文 ÷ クリック、直近90日）。切り上げ、100〜600 に収める
//     成約率は、まずそのキャンペーン（今はシリーズごとに1本）、注文が5件未満なら同じまとまり（PC／部品の出品）の全体、それもなければ N＝300（成約率1%の仮置き）
//   ・判定の期間：直近14日（きのうまで。データのない日も数える）は必ず見る。N に届かないときだけ、届くまで最長90日さかのぼる。
//     それでも届かなければ「保留」（下げる案・除外の案は出さない）
//   ・1クリックの上限：平均の注文額 × 成約率 × 目標の ACOS。実績が足りなければ定価 × まとまりの成約率（なければ1%）× 目標の ACOS で仮に出す
//   ・部品の名前だけの検索語句（「7800X3D」「rtx 5070 ti box」など）は、PC の広告から実績を待たずに完全一致で除外する
//     PC を表す言葉（ゲーミングPC・BTO・搭載 など）や自社のブランド名が付いた語句は守る

export const JUDGE = {
  /** 成約率を出すのに要る注文の数 */
  minOrdersForRate: 5,
  /** 成約率が出せないときの N（成約率1%の仮置き） */
  defaultN: 300,
  minN: 100,
  maxN: 600,
  /** 1% を見切る確からしさ（3 ÷ 成約率 ≒ 95%） */
  factor: 3,
  /** 必ず見る日数（きのうまで。データのない日も数える） */
  minDays: 14,
  /** さかのぼる上限の日数 */
  maxDays: 90,
  /** 成約率が出せないときの仮の成約率（1%） */
  defaultCvr: 0.01,
  bidMin: 2,
} as const;

export type Totals = { clicks: number; orders: number; sales: number; cost: number };

/** 成約率（注文 ÷ クリック）。注文が5件未満なら出さない */
export function conversionRate(t: { clicks: number; orders: number }): number | null {
  if (t.orders < JUDGE.minOrdersForRate || !(t.clicks > 0)) return null;
  return t.orders / t.clicks;
}

/** 要るクリック数 N と、その元 */
export function requiredClicks(own: { clicks: number; orders: number }, group: { clicks: number; orders: number } | null): { n: number; source: "campaign" | "group" | "default"; cvr: number | null } {
  const ownRate = conversionRate(own);
  const groupRate = group ? conversionRate(group) : null;
  const cvr = ownRate ?? groupRate;
  if (cvr === null) return { n: JUDGE.defaultN, source: "default", cvr: null };
  const n = Math.min(JUDGE.maxN, Math.max(JUDGE.minN, Math.ceil(JUDGE.factor / cvr)));
  return { n, source: ownRate !== null ? "campaign" : "group", cvr };
}

export type DayRow = { date: string } & Totals;
/** days は見た期間の日数（データのない日も数える。14〜90）。実績の行が1つもなければ 0 */
export type Window = Totals & { days: number; reached: boolean };

/** 直近14日は必ず足し、N クリックに届かないときだけ、届いた日まで（最長90日）さかのぼって足す。渡す行は新しい日が先でなくてもよい */
export function windowByClicks(days: DayRow[], n: number, today: string): Window {
  const must = addDaysYmd(today, -JUDGE.minDays);
  const floor = addDaysYmd(today, -JUDGE.maxDays);
  const sorted = days.filter((d) => d.date >= floor && d.date < today).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const w: Window = { clicks: 0, orders: 0, sales: 0, cost: 0, days: 0, reached: false };
  let last = "";
  for (const d of sorted) {
    if (d.date < must && d.date !== last && w.clicks >= n) break; // 14日より前は、前の日までで届いていれば足さない
    last = d.date;
    w.clicks += d.clicks;
    w.orders += d.orders;
    w.sales += d.sales;
    w.cost += d.cost;
  }
  if (last !== "") w.days = Math.max(JUDGE.minDays, daysBetween(last, today));
  w.reached = w.clicks >= n;
  return w;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function addDaysYmd(ymd: string, days: number): string {
  const t = Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * 1クリックの上限（円）。実績（注文5件以上）があれば 平均の注文額 × 成約率 × 目標の ACOS、
 * なければ 定価 × まとまりの成約率（なければ1%）× 目標の ACOS で仮に出す。目標が分からなければ null
 */
export function cpcCap(
  own: { clicks: number; orders: number; sales: number },
  targetPct: number | null,
  fallback: { price: number | null; groupCvr: number | null },
): { cap: number; provisional: boolean } | null {
  if (targetPct === null || !(targetPct > 0)) return null;
  const cvr = conversionRate(own);
  if (cvr !== null && own.sales > 0) {
    const aov = own.sales / own.orders;
    return { cap: Math.max(JUDGE.bidMin, Math.floor((aov * cvr * targetPct) / 100)), provisional: false };
  }
  if (fallback.price === null || !(fallback.price > 0)) return null;
  const rate = fallback.groupCvr ?? JUDGE.defaultCvr;
  return { cap: Math.max(JUDGE.bidMin, Math.floor((fallback.price * rate * targetPct) / 100)), provisional: true };
}

// ---------- 部品の名前だけの検索語句 ----------

/** PC を表す言葉（付いていたら守る） */
export const PC_WORDS = ["ゲーミングpc", "ゲーミングパソコン", "パソコン", "pc", "デスクトップ", "desktop", "bto", "搭載", "本体", "完成品", "ゲーミング", "gaming"];
/** 部品を探す言葉（部品の名前に付いていても、部品を買いたい人の検索） */
export const PART_SEARCH_WORDS = [
  "box", "バルク", "bulk", "リテール", "マザーボード", "マザボ", "クーラー", "cpuクーラー", "グリス", "ドライバ", "ドライバー", "ベンチマーク", "ベンチ",
  "価格", "最安", "最安値", "比較", "レビュー", "発売日", "性能", "消費電力", "温度", "中古", "新品", "単体", "グラボ", "グラフィックボード", "グラフィックカード",
  "ビデオカード", "cpu", "gpu", "ソケット", "am5", "am4", "lga1700", "lga1851",
];
/** 部品の名前のまわりによく付く言葉（メーカー・シリーズ） */
export const PART_NAME_WORDS = [
  "amd", "intel", "nvidia", "geforce", "radeon", "ryzen", "core", "ultra", "rtx", "gtx", "rx", "arc", "ti", "super", "xt", "xtx", "x3d",
  "i3", "i5", "i7", "i9", "r5", "r7", "r9", "asus", "msi", "gigabyte", "zotac", "palit", "玄人志向", "asrock", "sapphire", "powercolor",
];

const norm = (s: string) => s.normalize("NFKC").toLowerCase().trim();

/** 部品マスタの名前から、型番らしい言葉（数字を含む4文字以上。例 7800x3d・5070・14600kf。16gb などの容量は除く）を取り出す */
export function partModelTokens(names: string[]): string[] {
  const out = new Set<string>();
  for (const n of names)
    for (const t of norm(n).split(/[^0-9a-z]+/))
      if (t.length >= 4 && /\d/.test(t) && !/^\d{5,}$/.test(t) && !/^\d+(gb|tb|mb|w|mhz|ghz)$/.test(t)) out.add(t); // 容量・ワット数などは型番にしない
  return [...out];
}

/**
 * 部品の名前だけの語句か。型番らしい言葉を含み、PC を表す言葉・守る言葉（ブランド名など）がなく、
 * ほかの言葉がすべて部品の名前・部品を探す言葉で説明できるとき
 */
export function isComponentOnlyTerm(term: string, modelTokens: string[], protectWords: string[] = []): boolean {
  const t = norm(term);
  if (t === "" || modelTokens.length === 0) return false;
  const compact = t.replace(/\s+/g, "");
  if ([...PC_WORDS, ...protectWords.map(norm)].some((w) => w !== "" && compact.includes(w.replace(/\s+/g, "")))) return false;
  if (!modelTokens.some((m) => compact.includes(m))) return false;
  const known = [...modelTokens, ...PART_NAME_WORDS, ...PART_SEARCH_WORDS].map((w) => w.replace(/\s+/g, "")).sort((a, b) => b.length - a.length);
  for (const token of t.split(/\s+/)) {
    let rest = token;
    for (const k of known) if (k !== "") rest = rest.split(k).join("");
    rest = rest.replace(/[\s\-_/.・()（）]+/g, "");
    if (rest !== "" && !/^\d{1,3}$/.test(rest)) return false; // 「ryzen 7」の 7 のような短い数字は許す
  }
  return true;
}

/** 判定に使ったクリック数の書き方（案の理由に付ける） */
export function clicksNote(w: { clicks: number; days: number }, n: number): string {
  return `判定に使ったクリック ${w.clicks}回／要るクリック ${n}回（直近${w.days}日）`;
}
