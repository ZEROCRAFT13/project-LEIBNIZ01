import "server-only";
import { budgetCapStatus, capCheck, subcapCheck, subcapStatus } from "@/lib/amazon-ads/cap";
import { saveSpDrafts } from "@/lib/amazon-ads/create";
import { LIMITS, SP_TARGET_LIMITS, SP_TARGETING_NAME, type DraftKeyword, type SpTarget } from "@/lib/amazon-ads/create-calc";
import { ownKeywords, rivalKeywords, type Purpose } from "@/lib/amazon-ads/focus-calc";
import { splitBudgetBy } from "@/lib/amazon-ads/plan-calc";
import { rivalsForSkus } from "@/lib/amazon-ads/rivals";
import { customerBrandName } from "@/lib/brand";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";

// 自社商品・想定敵の広告の下書きをまとめて作る（仕様書 F14）。
//   ・商品ページを狙う下書き（商品ターゲティング）と、検索を狙う下書き（キーワード）の2本。キーワードと商品は同じ広告に混ぜない
//   ・作るのは下書きまで。Amazon に作るのは代表が「承認して作成」を押したとき（ルール4）

/** 自社の名前のキーワードの初めの値（画面で直せる） */
export async function defaultOwnKeywords(): Promise<DraftKeyword[]> {
  const names = await query<{ name: string }>(
    `SELECT DISTINCT s.name FROM core.listing_series s JOIN core.listing_children c ON c.series_id = s.id
       JOIN core.amazon_listings l ON l.sku_id = c.sku_id JOIN core.skus k ON k.id = l.sku_id WHERE l.active AND k.kind = 'pc' ORDER BY s.name`,
  );
  return ownKeywords(customerBrandName(), names.map((n) => n.name));
}

export type FocusInput = { purpose: Purpose; listingIds: number[]; totalBudget: number; bid: number; /** 自社の名前のキーワード（own だけ） */ keywords?: DraftKeyword[] };

export async function createFocusDrafts(userId: number, d: FocusInput, now: Date = new Date()): Promise<{ ok: boolean; message: string }> {
  const listings = await query<{ id: number; sku_id: number; code: string; asin: string; kind: string; role: string | null }>(
    `SELECT l.id::int AS id, l.sku_id::int AS sku_id, k.code, upper(l.asin) AS asin, k.kind, r.role
       FROM core.amazon_listings l JOIN core.skus k ON k.id = l.sku_id LEFT JOIN core.ad_sku_roles r ON r.sku_id = k.id
      WHERE l.id = ANY($1::bigint[]) AND l.active`,
    [d.listingIds],
  );
  if (listings.length === 0 || listings.length !== new Set(d.listingIds).size) return { ok: false, message: "見つからないか、使っていない出品があります。" };
  const none = listings.filter((l) => l.role === "none");
  if (none.length > 0) return { ok: false, message: `役割が「広告しない」の機種が入っています（${[...new Set(none.map((l) => l.code))].join("・")}）。外すか、役割を変えてください。` };
  // 同じ目的の広告を、同じ出品で二重に作らない（自分の広告どうしで競り合うため）
  const dup = await query<{ name: string }>(
    `SELECT DISTINCT d.name FROM core.ad_campaign_drafts d JOIN core.ad_draft_listings x ON x.draft_id = d.id LEFT JOIN core.ad_campaigns c ON c.campaign_id = d.campaign_id
      WHERE d.purpose = $1 AND x.listing_id = ANY($2::bigint[]) AND (d.status IN ('draft', 'failed') OR (d.status = 'created' AND upper(c.state) <> 'ARCHIVED'))`,
    [d.purpose, d.listingIds],
  );
  if (dup.length > 0) return { ok: false, message: `選んだ出品の広告がもうあります（${dup.map((x) => x.name).join("、")}）。作り直すときは、先に下書きを破棄するか、キャンペーンを削除してください。` };

  let targets: SpTarget[];
  let keywords: DraftKeyword[];
  let dropped = 0;
  if (d.purpose === "own") {
    const own = await query<{ asin: string; label: string }>(
      `SELECT DISTINCT ON (upper(l.asin)) upper(l.asin) AS asin, k.code || ' ' || k.name AS label FROM core.amazon_listings l JOIN core.skus k ON k.id = l.sku_id
        WHERE l.active AND upper(l.asin) ~ '^B0[0-9A-Z]{8}$' AND k.kind = ANY($1::text[]) ORDER BY upper(l.asin), l.id`,
      [[...new Set(listings.map((l) => l.kind))]],
    );
    // 広告する商品が1つだけなら、その商品のページには自分の広告を出せない
    const only = new Set(listings.map((l) => l.asin)).size === 1 ? listings[0].asin : null;
    const all = own.filter((o) => o.asin !== only);
    dropped = Math.max(0, all.length - SP_TARGET_LIMITS.max);
    targets = all.slice(0, SP_TARGET_LIMITS.max).map((o): SpTarget => ({ type: "asin", id: o.asin, matchType: "PRODUCT_EXACT", label: o.label.slice(0, SP_TARGET_LIMITS.labelMax), source: "own", bid: null }));
    keywords = d.keywords ?? [];
  } else {
    const r = await rivalsForSkus(listings.map((l) => l.sku_id));
    dropped = Math.max(0, r.asins.length - SP_TARGET_LIMITS.max);
    targets = r.asins.slice(0, SP_TARGET_LIMITS.max).map((a): SpTarget => ({ type: "asin", id: a.asin, matchType: "PRODUCT_EXACT", label: a.label, source: "competitor", bid: null }));
    keywords = rivalKeywords(r.brands);
  }
  if (targets.length === 0 && keywords.length === 0)
    return { ok: false, message: d.purpose === "own" ? "狙う自社の商品もキーワードもありません。" : "選んだ機種に「当てる相手」がありません。先に想定敵を登録してください。" };
  const split = splitBudgetBy(d.totalBudget, { ...(targets.length > 0 ? { product: 50 } : {}), ...(keywords.length > 0 ? { manual: 50 } : {}) });
  if (!split) return { ok: false, message: "合わせた1日の予算が足りません（広告1本につき100円以上の整数）。" };
  // 広告の1日の上限（ルール4）：配信中と、まだ作っていない下書きを足しても超えないこと。作るときにもう一度確かめる
  const total = (split.product ?? 0) + (split.manual ?? 0);
  const cs = await budgetCapStatus();
  const cap = capCheck(cs.cap, cs.used + cs.drafts, total);
  if (!cap.ok) return cap;
  const sub = subcapCheck(await subcapStatus(), listings.every((l) => l.kind === "parts") ? "parts" : "pc", total);
  if (!sub.ok) return sub;

  const first = listings.find((l) => l.id === d.listingIds[0])!;
  const head = `${d.purpose === "own" ? "自社商品" : "想定敵"} ${first.code}${listings.length > 1 ? ` 他${listings.length - 1}` : ""}`;
  const base = { listingId: d.listingIds[0], listingIds: d.listingIds, defaultBid: d.bid, purpose: d.purpose };
  const name = (t: "manual" | "product") => `${head} SP${t === "manual" ? "キーワード" : SP_TARGETING_NAME.product} ${todayJst(now).slice(0, 7)}`.slice(0, LIMITS.nameMax);
  const saved = await saveSpDrafts(userId, [
    ...(targets.length > 0 ? [{ ...base, targeting: "product" as const, name: name("product"), dailyBudget: split.product!, keywords: [], spTargets: targets }] : []),
    ...(keywords.length > 0 ? [{ ...base, targeting: "manual" as const, name: name("manual"), dailyBudget: split.manual!, keywords }] : []),
  ]);
  if (!saved.ok) return saved;
  return { ok: true, message: `下書きを${saved.ids.length}本作りました（狙う商品 ${targets.length}件${dropped > 0 ? `。上限を超えた${dropped}件は入れていません` : ""}・キーワード ${keywords.length}件）。` };
}
