// 広告の変更案の決まり（仕様書 F14）。DB を使わないので、そのままテストできる。数字はすべてここで計算し、AI に計算させない。
//   ・目標の ACOS ＝ 損益分岐の ACOS × 割合（設定。最初は 80%）
//   ・予算を上げる案：直近7日のうち3日以上、予算の9割以上を使い切っていて（予算切れで止まっている）、
//     14日の ACOS が目標以下、注文が2件以上 → 予算を2割上げる（100円単位で切り上げ）
//   ・予算を下げる案：キャンペーンの実績が要るクリック数 N に届き（追加設計書 4章）、同じキャンペーンに入札を下げる案がなく（先に入札、予算は最後）、
//     14日の ACOS が損益分岐を超えている（売れていないも含む）→ 2割下げる（100円単位で切り捨て、最低100円）
//   ・停止の案：配信中で、広告している機種の売れる在庫がすべて0台
//   ・再開の案：このシステムが在庫切れで止めたキャンペーンで、在庫が戻った（人が止めたものは再開しない）
import type { AdProduct } from "@/lib/amazon-ads/calc";

export const DEFAULT_TARGET_RATIO_PCT = 80;
export const BUDGET = {
  cappedShare: 0.9,
  cappedDaysMin: 3,
  ordersMin: 2,
  raise: 1.2,
  lower: 0.8,
  min: 100,
  step: 100,
} as const;

/** 目標の ACOS（%・小数1桁）。損益分岐が分からなければ null */
export function targetAcosPct(breakevenPct: number | null, ratioPct: number): number | null {
  if (breakevenPct === null || !(breakevenPct > 0)) return null;
  return Math.round((breakevenPct * ratioPct) / 10) / 10;
}

/** 設定の割合（%）。おかしな値は初期値 */
export function parseRatioPct(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isInteger(n) && n >= 10 && n <= 150 ? n : DEFAULT_TARGET_RATIO_PCT;
}

const acosOf = (cost: number, sales: number): number | null => (sales > 0 ? Math.round((cost * 1000) / sales) / 10 : null);
const yen = (n: number) => `${n.toLocaleString("ja-JP")}円`;

export type BudgetInput = {
  dailyBudget: number | null;
  /** 直近7日（きのうまで）の日ごとの広告費 */
  last7Costs: number[];
  cost14: number;
  sales14: number;
  orders14: number;
  targetPct: number | null;
  breakevenPct: number | null;
  /** 下げる案を出してよいか（キャンペーンの実績が要るクリック数 N に届き、同じキャンペーンに入札を下げる案がない。追加設計書 4章） */
  canLower: boolean;
};
export type Proposal = { proposed: number; reason: string; basis: Record<string, number | string | null> };

export function budgetProposal(i: BudgetInput): Proposal | null {
  const b = i.dailyBudget;
  if (b === null || !(b > 0)) return null;
  const acos = acosOf(i.cost14, i.sales14);
  const capped = i.last7Costs.filter((c) => c >= b * BUDGET.cappedShare).length;
  const basis = { dailyBudget: b, cappedDays7: capped, cost14: i.cost14, sales14: i.sales14, orders14: i.orders14, acos14: acos, targetAcos: i.targetPct, breakevenAcos: i.breakevenPct };
  if (capped >= BUDGET.cappedDaysMin && i.orders14 >= BUDGET.ordersMin && acos !== null && i.targetPct !== null && acos <= i.targetPct) {
    const proposed = Math.ceil((b * BUDGET.raise) / BUDGET.step) * BUDGET.step;
    if (proposed > b)
      return {
        proposed,
        reason: `直近7日のうち${capped}日、予算の9割以上を使い切っています（予算切れで止まっている）。14日の ACOS ${acos}% は目標 ${i.targetPct}% 以下なので、予算を ${yen(b)} → ${yen(proposed)} に上げる案です。`,
        basis,
      };
  }
  const losing = i.breakevenPct !== null ? acos === null || acos > i.breakevenPct : acos === null;
  if (i.canLower && i.cost14 > 0 && losing) {
    const proposed = Math.max(BUDGET.min, Math.floor((b * BUDGET.lower) / BUDGET.step) * BUDGET.step);
    if (proposed < b)
      return {
        proposed,
        reason:
          acos === null
            ? `14日で広告費 ${yen(i.cost14)} を使い、広告からの売上がありません。予算を ${yen(b)} → ${yen(proposed)} に下げる案です。`
            : `14日の ACOS ${acos}% が損益分岐 ${i.breakevenPct}% を超えています（広告費 ${yen(i.cost14)}）。予算を ${yen(b)} → ${yen(proposed)} に下げる案です。`,
        basis,
      };
  }
  return null;
}

export type StockInput = {
  state: string;
  /** 広告している機種と、いま売れる在庫（FBA の販売可能＋自社出荷の出品の数。sellable-sql.ts） */
  skus: { code: string; sellable: number }[];
  /** このキャンペーンを最後に止めた・再開したのが、このシステムの案（在庫切れ）か */
  pausedByStockProposal: boolean;
};

const STOCK_LIST_MAX = 8;

export function stockProposal(i: StockInput): { kind: "pause" | "resume"; reason: string; basis: Record<string, number | string | null> } | null {
  if (i.skus.length === 0) return null;
  const total = i.skus.reduce((s, x) => s + Math.max(0, x.sellable), 0);
  const each = i.skus.map((x) => `${x.code} ${Math.max(0, x.sellable)}台`);
  // 理由に出すのは8機種まで（機種が多いと、理由の500文字を超えて案を残せない）。全部は basis に残す
  const list = each.slice(0, STOCK_LIST_MAX).join("・") + (each.length > STOCK_LIST_MAX ? ` ほか${each.length - STOCK_LIST_MAX}機種` : "");
  const basis = { sellable: total, skus: each.join("・") };
  const state = i.state.toUpperCase();
  if (state === "ENABLED" && total === 0)
    return { kind: "pause", reason: `広告している機種の在庫がありません（${list}）。売れないのに広告費がかかるので、止める案です。`, basis };
  if (state === "PAUSED" && i.pausedByStockProposal && total > 0)
    return { kind: "resume", reason: `在庫切れで止めた広告です。在庫が戻った（${list}）ので、再開する案です。`, basis };
  return null;
}

export type ProposalKind = "budget" | "pause" | "resume" | "bid" | "keyword_add" | "keyword_negative" | "product_add" | "product_negative" | "rename" | "archive";
export const PROPOSAL_KIND_LABEL: Record<ProposalKind, string> = {
  budget: "1日の予算",
  pause: "停止",
  resume: "再開",
  bid: "入札",
  keyword_add: "キーワードの追加",
  keyword_negative: "キーワードの除外",
  product_add: "狙う商品の追加",
  product_negative: "商品の除外",
  rename: "名前",
  archive: "削除",
};

/** 広告 API に送る中身（キャンペーンの予算・状態の変更）。SP・SB は Ads API v1、SD は従来の API */
export function campaignUpdateBody(product: AdProduct, campaignId: string, change: { dailyBudget?: number; state?: "ENABLED" | "PAUSED"; name?: string }): unknown {
  if (product === "sd") {
    const row: Record<string, unknown> = { campaignId: Number(campaignId) };
    if (change.dailyBudget !== undefined) row.budget = change.dailyBudget;
    if (change.state) row.state = change.state.toLowerCase();
    if (change.name !== undefined) row.name = change.name;
    return [row];
  }
  const row: Record<string, unknown> = { campaignId };
  if (change.dailyBudget !== undefined)
    row.budgets = [{ budgetType: "MONETARY", recurrenceTimePeriod: "DAILY", budgetValue: { monetaryBudgetValue: { monetaryBudget: { value: change.dailyBudget } } } }];
  if (change.state) row.state = change.state;
  if (change.name !== undefined) row.name = change.name;
  return { campaigns: [row] };
}

/** キャンペーンの削除（Amazon ではアーカイブ。元に戻せない）。SP・SB は v1 の delete、SD は従来の PUT で state を archived に */
export function campaignArchiveBody(product: AdProduct, campaignId: string): unknown {
  if (product === "sd") return [{ campaignId: Number(campaignId), state: "archived" }];
  return { campaignIds: [campaignId] };
}

export const CAMPAIGN_NAME_MAX = 128;
/** キャンペーン名を確かめる（空白をそろえ、制御文字を落とす。1〜128文字） */
export function campaignName(v: unknown): { ok: true; name: string } | { ok: false; message: string } {
  const name = (typeof v === "string" ? v : "").normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (!name) return { ok: false, message: "名前を入れてください。" };
  if (name.length > CAMPAIGN_NAME_MAX) return { ok: false, message: `名前は${CAMPAIGN_NAME_MAX}文字までです。` };
  return { ok: true, name };
}

/** 広告 API の返事が成功か（v1 は 207 の success/error、SD は [{code}]）。失敗なら理由 */
export function updateResult(product: AdProduct, body: unknown): { ok: true } | { ok: false; error: string } {
  if (product === "sd") {
    const first = Array.isArray(body) ? (body[0] as Record<string, unknown> | undefined) : undefined;
    if (first?.code === "SUCCESS") return { ok: true };
    return { ok: false, error: String(first?.description ?? first?.code ?? "広告 API の返事が読めません").slice(0, 200) };
  }
  const b = (body && typeof body === "object" ? body : {}) as { success?: unknown[]; error?: { errors?: { message?: unknown }[] }[] };
  if (Array.isArray(b.success) && b.success.length > 0) return { ok: true };
  const msg = b.error?.[0]?.errors?.[0]?.message;
  return { ok: false, error: (typeof msg === "string" ? msg : "広告 API の返事が読めません").slice(0, 200) };
}

// ---------- 入札・キーワード（広告運用 追加設計書 4章・13章：直近14日の実績から。要るクリック数 N に届かなければ、届くまで最長90日さかのぼる） ----------
//   ・N に届かない（保留）うちは、下げる案・除外の案を出さない。入札は1クリックの上限を超えない範囲で据え置く
//   ・入札を下げる：N に届き、注文0件 → 3割下げる。N に届き、ACOS が目標の1.1倍を超える → 目標に合う入札まで（一度に3割まで）
//   ・入札を上げる：注文2件以上で、ACOS が目標の7割より低い → 15%上げる（1クリックの上限まで）
//   ・入札が1クリックの上限を超えていれば、上限まで下げる
//   ・入札は円の整数、最低2円。自分の入札額を持っているターゲットだけ（広告グループの入札額を使っているものは出さない）
//   ・キーワードを追加：検索語句で注文2件以上・ACOS が目標以下で、まだ完全一致のキーワードにない → 完全一致で追加（入札は1クリックの上限まで）
//     （オートのキャンペーンには足せないので、同じ機種を広告しているマニュアルのキャンペーンに足す。無ければ出さない）
//   ・キーワードを除外：検索語句で N に届き、注文0件 → その広告グループで完全一致の除外
//   ・ASIN（B0…）の検索語句は、キーワードの追加・除外の案にしない
export const BID = { lowerShare: 1.1, raiseShare: 0.7, maxCut: 0.7, raise: 1.15, raiseMinOrders: 2, min: 2 } as const;
export const HARVEST = { minOrders: 2 } as const;

/** 判定に使った実績（直近14日。N に届かなければ最長90日）。days は見た期間の日数 */
export type Judged = { clicks: number; orders: number; cost: number; sales: number; days: number; need: number; reached: boolean };
const note = (j: Judged) => `（判定に使ったクリック ${j.clicks}回／要るクリック ${j.need}回、直近${j.days}日）`;
const judgedBasis = (j: Judged) => ({ clicks: j.clicks, orders: j.orders, cost: j.cost, sales: j.sales, days: j.days, needClicks: j.need, reached: j.reached ? "yes" : "no" });

export type BidInput = Judged & { bid: number; targetPct: number | null; label: string; cap: number | null };

export function bidProposal(i: BidInput): Proposal | null {
  if (!(i.bid > 0)) return null;
  const acos = acosOf(i.cost, i.sales);
  const basis = { bid: i.bid, ...judgedBasis(i), acos, targetAcos: i.targetPct, cpcCap: i.cap };
  const out = (proposed: number, why: string): Proposal | null => {
    let p = Math.max(BID.min, Math.round(proposed));
    if (i.cap !== null && p > i.cap && p > i.bid) p = Math.max(i.bid, i.cap); // 上げるときは上限まで
    return p === i.bid ? null : { proposed: p, reason: `${i.label}：${why}入札を ${yen(i.bid)} → ${yen(p)} に${p > i.bid ? "上げる" : "下げる"}案です。${note(i)}`, basis };
  };
  if (i.reached && i.orders === 0) return out(Math.floor(i.bid * BID.maxCut), `クリック ${i.clicks}回・広告費 ${yen(i.cost)} で注文がありません。`);
  if (i.reached && acos !== null && i.targetPct !== null && acos > i.targetPct * BID.lowerShare)
    return out(Math.max(Math.floor(i.bid * BID.maxCut), (i.bid * i.targetPct) / acos), `ACOS ${acos}% が目標 ${i.targetPct}% を超えています。`);
  if (i.orders >= BID.raiseMinOrders && acos !== null && i.targetPct !== null && acos < i.targetPct * BID.raiseShare) {
    const r = out(Math.ceil(i.bid * BID.raise), `ACOS ${acos}% は目標 ${i.targetPct}% より十分低く、注文が取れています（${i.orders}件）。`);
    if (r) return r;
  }
  if (i.cap !== null && i.bid > i.cap) return out(i.cap, `1クリックの上限 ${yen(i.cap)} を超えています。`);
  return null;
}

export const isAsinTerm = (term: string) => /^b0[0-9a-z]{8}$/i.test(term.trim());
/** キーワードの比べ方（全角半角・大文字小文字・空白をそろえる） */
export const normKeyword = (s: string) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");

export type TermInput = Judged & { term: string; targetPct: number | null; cap?: number | null };

/** 検索語句を完全一致のキーワードとして足す案か。足すなら新しいキーワードの入札（クリック単価の1.1倍、最低2円、1クリックの上限まで） */
export function harvestProposal(i: TermInput): { bid: number; reason: string; basis: Record<string, number | string | null> } | null {
  if (isAsinTerm(i.term) || i.orders < HARVEST.minOrders || i.targetPct === null || i.clicks <= 0) return null;
  const acos = acosOf(i.cost, i.sales);
  if (acos === null || acos > i.targetPct) return null;
  const raw = Math.max(BID.min, Math.round((i.cost / i.clicks) * 1.1));
  const bid = i.cap != null ? Math.max(BID.min, Math.min(raw, i.cap)) : raw;
  return {
    bid,
    reason: `検索語句「${i.term}」で注文 ${i.orders}件・ACOS ${acos}%（目標 ${i.targetPct}% 以下）。完全一致のキーワードとして足し、入札 ${yen(bid)}（クリック単価の1.1倍${bid < raw ? "、1クリックの上限まで" : ""}）で狙う案です。${note(i)}`,
    basis: { ...judgedBasis(i), acos, targetAcos: i.targetPct, bid, cpcCap: i.cap ?? null },
  };
}

/** 検索語句を完全一致で除外する案か（実績：N に届いて注文0件） */
export function negativeProposal(i: TermInput): { reason: string; basis: Record<string, number | string | null> } | null {
  if (isAsinTerm(i.term) || i.orders > 0 || !i.reached) return null;
  return {
    reason: `検索語句「${i.term}」はクリック ${i.clicks}回・広告費 ${yen(i.cost)} で注文がありません。この広告グループで完全一致の除外にする案です（実績）。${note(i)}`,
    basis: { ...judgedBasis(i), basisKind: "実績" },
  };
}

/** 関連性での除外の案（Claude が「関係ない」と仕分けた語句。実績を待たない） */
export function relevanceNegativeProposal(term: string, clicks: number, why: string): { reason: string; basis: Record<string, number | string | null> } {
  return {
    reason: `検索語句「${term}」は、この商品と関係のない検索です（Claude の仕分け：${why}）。この広告グループで完全一致の除外にする案です（関連性。クリック ${clicks}回・注文0件）。`,
    basis: { clicks, basisKind: "関連性", aiReason: why },
  };
}

/** 部品の名前だけの検索語句を、PC の広告で完全一致の除外にする案（実績を待たない） */
export function componentNegativeProposal(term: string, clicks: number): { reason: string; basis: Record<string, number | string | null> } {
  return {
    reason: `検索語句「${term}」は部品の名前だけの語句です（部品を単体で買いたい人の検索で、PC はほぼ売れません）。この広告グループで完全一致の除外にする案です。`,
    basis: { clicks, basisKind: "部品の名前だけ" },
  };
}

const V1_AD_PRODUCT = { sp: "SPONSORED_PRODUCTS", sb: "SPONSORED_BRANDS" } as const;

/** ターゲットの入札を変える中身 */
export function targetBidBody(product: AdProduct, targetId: string, bid: number): unknown {
  if (product === "sd") return [{ targetId: Number(targetId), bid }];
  return { targets: [{ targetId, bid: { bid } }] };
}

/** 完全一致のキーワード（または除外）を作る中身。SD にはキーワードがない */
export function createKeywordBody(product: "sp" | "sb", adGroupId: string, keyword: string, negative: boolean, bid: number | null): unknown {
  const t: Record<string, unknown> = {
    adGroupId,
    adProduct: V1_AD_PRODUCT[product],
    negative,
    state: "ENABLED",
    targetType: "KEYWORD",
    targetDetails: { keywordTarget: { keyword, matchType: "EXACT" } },
  };
  if (!negative && bid !== null) t.bid = { bid };
  return { targets: [t] };
}

/** 商品（ASIN）を狙う・除外するターゲットを作る中身（SP。その商品だけ）。除外には入札を付けない */
export function createProductBody(adGroupId: string, asin: string, negative: boolean, bid: number | null): unknown {
  const t: Record<string, unknown> = {
    adGroupId,
    adProduct: V1_AD_PRODUCT.sp,
    negative,
    state: "ENABLED",
    targetType: "PRODUCT",
    targetDetails: { productTarget: { matchType: "PRODUCT_EXACT", product: { productId: asin }, productIdType: "ASIN" } },
  };
  if (!negative && bid !== null) t.bid = { bid };
  return { targets: [t] };
}

/** 作ったターゲットの ID（v1 の 207 の success から） */
export function createdTargetId(body: unknown): string | null {
  const s = (body as { success?: { target?: { targetId?: unknown } }[] } | null)?.success?.[0]?.target?.targetId;
  const id = typeof s === "number" ? String(s) : typeof s === "string" ? s : "";
  return /^[0-9]{1,30}$/.test(id) ? id : null;
}

/** 案の中身を1行で（画面と Claude への入力で同じ書き方） */
export function proposalChangeText(p: {
  kind: ProposalKind;
  currentValue: number | null;
  proposedValue: number | null;
  keyword: string | null;
  targetText: string | null;
  targetMatch: string | null;
  adGroupName: string | null;
  newName?: string | null;
}): string {
  const y = (n: number | null) => (n === null ? "—" : yen(n));
  if (p.kind === "rename") return `名前を「${p.newName ?? ""}」に変える`;
  if (p.kind === "archive") return "キャンペーンを削除する（アーカイブ）";
  if (p.kind === "budget") return `1日の予算 ${y(p.currentValue)} → ${y(p.proposedValue)}`;
  if (p.kind === "pause") return "キャンペーンを止める";
  if (p.kind === "resume") return "キャンペーンを再開する";
  if (p.kind === "bid") return `入札 ${y(p.currentValue)} → ${y(p.proposedValue)}（${p.targetText ?? p.adGroupName ?? "ターゲット"}${p.targetMatch ? ` ${p.targetMatch}` : ""}）`;
  if (p.kind === "keyword_add") return `キーワード「${p.keyword}」を完全一致で追加（入札 ${y(p.proposedValue)}${p.adGroupName ? `・${p.adGroupName}` : ""}）`;
  if (p.kind === "keyword_negative") return `検索語句「${p.keyword}」を完全一致で除外${p.adGroupName ? `（${p.adGroupName}）` : ""}`;
  if (p.kind === "product_add") return `商品 ${p.keyword} を狙う先に追加（入札 ${y(p.proposedValue)}）`;
  if (p.kind === "product_negative") return `商品 ${p.keyword} のページを除外${p.adGroupName ? `（${p.adGroupName}）` : ""}`;
  return PROPOSAL_KIND_LABEL[p.kind];
}
