// 広告の方針表と週1回の診断の決まり（広告運用 追加設計書 5章・6章・9章）。DB を使わない。
//   ・「決めた割合」（目標の ACOS ＝ 損益分岐 × 割合）をシリーズごとに持ち、TACoS で上げ下げする案を出す（案。変えるのは代表）
//     直近30日の TACoS が目標より2割以上低い → 10ポイント上げる／目標を超えた → 10ポイント下げる。幅は 50〜100%
//     シリーズの直近30日のクリックが要るクリック数 N に届かないときは出さない
//   ・機種の役割：主力／ふつう／スペック指名だけ／広告しない（最初はふつう）
//   ・診断：直近4週とその前の4週を、シリーズごとに並べる（クリック率・広告の成約率・ページ全体の成約率・広告を除いた流入の目安・TACoS）

export const RATIO = { min: 50, max: 100, step: 10, lowShare: 0.8 } as const;
export const ROLE_LABEL = { main: "主力", normal: "ふつう", spec_only: "スペック指名だけ", none: "広告しない" } as const;
export type SkuRole = keyof typeof ROLE_LABEL;
export const isRole = (v: unknown): v is SkuRole => typeof v === "string" && v in ROLE_LABEL;

/** キャンペーン名に「主力」が入っているか（選んだ機種の役割を「主力」にする合図） */
export const hasMainWord = (name: string): boolean => name.normalize("NFKC").includes("主力");

/**
 * 広告グループを分けた下書きで、主力（最初の広告グループ）に入れる出品。
 *   ・「スペック指名だけ」は入れない
 *   ・「主力」の機種があれば、主力だけにする。ただし、ほかの広告グループに入っていない出品は残す（どこにも広告が出なくなるため）
 * 広告グループを分けていなければ、全部入れる
 */
export function mainGroupListings<T extends { listingId: number; role: SkuRole }>(listings: T[], extraGroups: { listingIds: number[] }[]): T[] {
  if (extraGroups.length === 0) return listings;
  const rest = listings.filter((l) => l.role !== "spec_only");
  if (!rest.some((l) => l.role === "main")) return rest;
  const elsewhere = new Set(extraGroups.flatMap((g) => g.listingIds));
  return rest.filter((l) => l.role === "main" || !elsewhere.has(l.listingId));
}

export type RatioSuggestion = { proposed: number; reason: string };

export function suggestRatio(i: { tacosPct: number | null; targetPct: number | null; ratioPct: number; clicks: number; need: number; sellable?: number | null }): RatioSuggestion | null {
  if (i.targetPct === null || i.tacosPct === null || i.clicks < i.need) return null;
  // 上げる案は、売れる在庫（FBA の販売可能）があるシリーズだけ。在庫が分からない（取り込み前）ときは止めない（追加設計書 5章）
  if (i.tacosPct < i.targetPct * RATIO.lowShare && i.ratioPct < RATIO.max && i.sellable === 0) return null;
  if (i.tacosPct < i.targetPct * RATIO.lowShare && i.ratioPct < RATIO.max) {
    const p = Math.min(RATIO.max, i.ratioPct + RATIO.step);
    return { proposed: p, reason: `直近30日の TACoS ${i.tacosPct}% は目標 ${i.targetPct}% より2割以上低いので、割合を ${i.ratioPct}% → ${p}% に上げる案です（目標の ACOS が上がり、入札を強めにできます）。` };
  }
  if (i.tacosPct > i.targetPct && i.ratioPct > RATIO.min) {
    const p = Math.max(RATIO.min, i.ratioPct - RATIO.step);
    return { proposed: p, reason: `直近30日の TACoS ${i.tacosPct}% が目標 ${i.targetPct}% を超えたので、割合を ${i.ratioPct}% → ${p}% に下げる案です。` };
  }
  return null;
}

/** 入力の％・整数を読む（方針表の画面。空なら null） */
export function parsePct(v: unknown, min: number, max: number, decimals = 0): number | null | "bad" {
  const s = typeof v === "string" ? v.trim().normalize("NFKC") : v == null ? "" : String(v);
  if (s === "") return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < min || n > max) return "bad";
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
}

// ---------- 週1回の診断 ----------

export type PeriodNumbers = { impressions: number; clicks: number; cost: number; adOrders: number; adSales: number; sessions: number; units: number; totalSales: number };
export type DiagnosisMetrics = {
  ctrPct: number | null;
  adCvrPct: number | null;
  pageCvrPct: number | null;
  organicSessions: number | null;
  tacosPct: number | null;
  cost: number;
  clicks: number;
  sessions: number;
  /** 関係ない（仕分けで unrelated）と分かった検索語句に使った広告費の割合（追加設計書 9章） */
  irrelevantCostPct?: number | null;
  /** 予算内で配信できた時間の割合（毎時に読んだ予算の使い具合が100%未満だった回の割合） */
  inBudgetPct?: number | null;
};
const pct = (a: number, b: number, d = 2) => (b > 0 ? Math.round((a / b) * 100 * 10 ** d) / 10 ** d : null);

export function diagnosisMetrics(p: PeriodNumbers): DiagnosisMetrics {
  return {
    ctrPct: pct(p.clicks, p.impressions),
    adCvrPct: pct(p.adOrders, p.clicks),
    pageCvrPct: pct(p.units, p.sessions),
    // セッションから広告のクリックを引いたもの（数え方がちがうもの同士なので目安）
    organicSessions: p.sessions > 0 ? Math.max(0, p.sessions - p.clicks) : null,
    tacosPct: pct(p.cost, p.totalSales, 1),
    cost: p.cost,
    clicks: p.clicks,
    sessions: p.sessions,
  };
}

/** 関係ない語句の広告費の割合：検索語句ごとの広告費のうち、関係ないと仕分けた語句の分（％、小数1桁） */
export function irrelevantCostPct(terms: { cost: number; unrelated: boolean }[]): number | null {
  const all = terms.reduce((a, t) => a + t.cost, 0);
  return pct(terms.filter((t) => t.unrelated).reduce((a, t) => a + t.cost, 0), all, 1);
}

/** 予算内で配信できた時間の割合：毎時に読んだ予算の使い具合のうち、100%未満だった回の割合（％、整数） */
export function inBudgetPct(usagePcts: number[]): number | null {
  return pct(usagePcts.filter((u) => u < 100).length, usagePcts.length, 0);
}

/** 週のはじめ（月曜。日本時間の日付） */
export function weekStart(today: string): string {
  const t = Date.parse(`${today}T00:00:00Z`);
  const dow = new Date(t).getUTCDay(); // 0=日
  const back = (dow + 6) % 7;
  return new Date(t - back * 86_400_000).toISOString().slice(0, 10);
}

/** Claude の答えを確かめる：シリーズごとに各3つまで・1つ200文字まで、入力にない数字が出ていない */
export function parseDiagnosis(
  body: unknown,
  keys: Set<string>,
  inputNumbersOk: (s: string) => boolean,
): { bySeries: Map<string, { ad: string[]; page: string[] }>; dropped: number } {
  const out = new Map<string, { ad: string[]; page: string[] }>();
  let dropped = 0;
  const list = (body as { series?: unknown })?.series;
  for (const r of Array.isArray(list) ? list : []) {
    const o = (r ?? {}) as Record<string, unknown>;
    const key = typeof o.key === "string" ? o.key : "";
    if (!keys.has(key)) {
      dropped += 1;
      continue;
    }
    const clean = (v: unknown) =>
      (Array.isArray(v) ? v : [])
        .filter((x): x is string => typeof x === "string" && x.trim() !== "")
        .map((x) => x.trim().slice(0, 200))
        .filter((x) => {
          const ok = inputNumbersOk(x);
          if (!ok) dropped += 1;
          return ok;
        })
        .slice(0, 3);
    out.set(key, { ad: clean(o.adFixes), page: clean(o.pageFixes) });
  }
  return { bySeries: out, dropped };
}

// ---------- 小物：広告が成り立つか（追加設計書 14章） ----------

export type Viability = { unitGross: number; cvrPct: number; breakevenCpc: number; cap: number; viable: boolean; setSize: number | null; provisional: boolean };

/**
 * 損益分岐のクリック単価 ＝ 1個の粗利（Amazon の手数料・送料の後、広告費の前）× 成約率。これに決めた割合を掛けたものを1クリックの上限にする。
 * 上限が最低の入札（2円）を下回れば成り立たない。何個のセットなら成り立つか（10個まで）も出す
 */
export function viability(unitGross: number, cvr: number, ratioPct: number, provisional = false): Viability | null {
  if (!(unitGross > 0) || !(cvr > 0) || !(ratioPct > 0)) return null;
  const breakevenCpc = Math.floor(unitGross * cvr);
  const cap = Math.floor((unitGross * cvr * ratioPct) / 100);
  const viable = cap >= 2;
  let setSize: number | null = null;
  if (!viable) for (let n = 2; n <= 10 && setSize === null; n++) if (Math.floor((n * unitGross * cvr * ratioPct) / 100) >= 2) setSize = n;
  return { unitGross: Math.round(unitGross), cvrPct: Math.round(cvr * 1000) / 10, breakevenCpc, cap, viable, setSize, provisional };
}
