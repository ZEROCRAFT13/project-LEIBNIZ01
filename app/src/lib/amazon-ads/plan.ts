import "server-only";
import { callClaude, claudeReady } from "@/lib/ai/claude";
import { extractJson, numbersFromInput } from "@/lib/ai/claude-calc";
import { adsConfigFromEnv, type AdsConfig } from "@/lib/amazon-ads/calc";
import type { Fetch } from "@/lib/amazon-ads/client";
import { recommendKeywords, recommendProductTargets, saveSpDrafts } from "@/lib/amazon-ads/create";
import { minBudgetPerCampaign, specKeywords } from "@/lib/amazon-ads/spec-calc";
import { LIMITS, type ExtraGroup } from "@/lib/amazon-ads/create-calc";
import { parseSpec } from "@/lib/amazon/listing-skus-calc";
import { selfTargets, type SpTarget, type SpTargeting } from "@/lib/amazon-ads/create-calc";
import { competitorCandidates, type CatalogItem } from "@/lib/amazon/catalog-calc";
import { createSpApi, spApiConfigFromEnv, type CatalogApi } from "@/lib/amazon/sp-api";
import { budgetCapStatus, subcapCheck, subcapStatus } from "@/lib/amazon-ads/cap";
import { maxCpc, parsePlanAnswer, PLAN_PROMPT, planInputJson, planNames, planNumbers, splitBudgetBy, type PlanInput } from "@/lib/amazon-ads/plan-calc";
import { sameBrand } from "@/lib/amazon-ads/focus-calc";
import { rivalsForSkus } from "@/lib/amazon-ads/rivals";
import { targetAcosForSkus } from "@/lib/amazon-ads/proposals";
import { query } from "@/lib/db";
import { todayJst } from "@/lib/format";

// 新しい広告の設定を Claude に考えてもらい、SP の下書き（オート・マニュアル・商品ターゲティングのうち選んだもの）を作る（仕様書 F14）。
//   ・Claude に送るのは出品の機種名・ASIN・おすすめキーワード・売れた検索語句・目標の ACOS、商品ターゲティングの候補
//     （Amazon のおすすめのカテゴリ、カタログで見つけたほかの会社の商品の名前・ブランド、自社のほかの機種）だけ（個人情報なし。窓口で伏せ字の確認も通す）
//   ・Claude が決めるのは言葉と、候補の中からの選択（呼び名・キーワード・一致の種類・狙うカテゴリと商品・考えの説明）。
//     競合の ASIN は Claude に作らせず、SP-API のカタログ検索で見つかった実在の商品から選ばせる。入札はプログラムが計算する（ルール5）
//   ・1日の予算は代表が決めた合計を、画面で決めた割合で分ける。広告の1日の上限を超えるなら作らない（ルール4）
//   ・作るのは下書きまで。Amazon に作るのは代表が「承認して作成」を押したとき（ルール4）

export type PlanResult = { ok: true; message: string; draftIds: number[] } | { ok: false; message: string };

export async function planWithClaude(
  userId: number,
  listingIds: number[],
  totalBudget: number,
  deps: {
    /** 1本あたりの予算の最低（テスト用に与える。null なら確かめない。省けば実績から計算） */
    campaignFloor?: number | null;
    config?: AdsConfig | null;
    f?: Fetch;
    claudeFetch?: typeof fetch;
    env?: Record<string, string | undefined>;
    now?: Date;
    /** 作る種類と予算の割合（なければマニュアル 6・オート 4） */
    weights?: Partial<Record<SpTargeting, number>>;
    /** カタログ検索（テストではまねる。なければ SP-API） */
    catalog?: CatalogApi | null;
  } = {},
): Promise<PlanResult> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  if (!claudeReady(env)) return { ok: false, message: "この環境では Claude API を使えません（本番だけ）。" };
  const weights = deps.weights ?? { manual: 6, auto: 4 };
  const split = splitBudgetBy(totalBudget, weights);
  if (!split) return { ok: false, message: "作る種類を選び、合計の1日の予算を「100円 × 選んだ種類の数」以上の整数にしてください（割合は1〜100の整数）。" };
  const kinds = (["auto", "manual", "product"] as const).filter((k) => split[k] !== undefined);
  const totalSplit = kinds.reduce((a, k) => a + split[k]!, 0);
  // 本数の上限（追加設計書 6章）：1本に「1日10クリックぶん」（直近90日の SP の平均のクリック単価 × 10）を置けなければ作らない。
  // 本数を増やすと1本あたりの予算が減り、表示が止まるため。クリックが50回より少なければ確かめない
  const [cpcRow] = await query<{ clicks: number; cost: number }>(
    `SELECT coalesce(sum(d.clicks), 0)::int AS clicks, coalesce(sum(d.cost), 0)::bigint AS cost FROM core.ad_campaign_daily d JOIN core.ad_campaigns c ON c.campaign_id = d.campaign_id
      WHERE c.ad_product = 'sp' AND d.metric_date >= $1::date - 90`,
    [todayJst(now)],
  );
  const minPer = deps.campaignFloor !== undefined ? deps.campaignFloor : minBudgetPerCampaign(cpcRow?.clicks ?? 0, Number(cpcRow?.cost ?? 0));
  const thin = minPer === null ? [] : Object.entries(split).filter(([, v]) => typeof v === "number" && v < minPer);
  if (minPer !== null && thin.length > 0)
    return {
      ok: false,
      message: `1本あたりの予算が少なすぎます（1日10クリックぶん＝${minPer.toLocaleString("ja-JP")}円に届かない本があります）。作る種類を減らすか、1日の予算を増やしてください。`,
    };
  // 広告の1日の上限（ルール4）：配信中の合計と、まだ作っていない下書きの予算を足しても超えないこと
  const cs = await budgetCapStatus();
  if (cs.cap !== null && cs.used + cs.drafts + totalSplit > cs.cap) {
    const room = Math.max(0, cs.cap - cs.used - cs.drafts);
    return {
      ok: false,
      message: `広告の1日の上限 ${cs.cap.toLocaleString("ja-JP")}円を超えます（配信中 ${cs.used.toLocaleString("ja-JP")}円・承認待ちの下書き ${cs.drafts.toLocaleString("ja-JP")}円。残り ${room.toLocaleString("ja-JP")}円）。`,
    };
  }
  const listings = await query<{ id: number; sku_id: number; code: string; name: string; asin: string; fulfillment: string }>(
    `SELECT l.id::int AS id, l.sku_id::int AS sku_id, s.code, s.name, l.asin, l.fulfillment
       FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id WHERE l.id = ANY($1::bigint[]) AND l.active`,
    [listingIds],
  );
  if (listings.length === 0 || listings.length !== new Set(listingIds).size) return { ok: false, message: "見つからないか、使っていない出品があります。" };
  const ordered = listingIds.map((id) => listings.find((l) => l.id === id)!).filter(Boolean);
  // 内訳（PC／小物）の1日の上限も超えない（追加設計書 14章）
  {
    const kinds = await query<{ kind: string }>(`SELECT DISTINCT k.kind FROM core.skus k WHERE k.id = ANY($1::bigint[])`, [ordered.map((l) => l.sku_id)]);
    const grp = kinds.length > 0 && kinds.every((k) => k.kind === "parts") ? "parts" : "pc";
    const sub = subcapCheck(await subcapStatus(), grp, totalSplit);
    if (!sub.ok) return { ok: false, message: sub.message };
  }
  // 機種の役割が「広告しない」の出品は、新しい広告に入れない（追加設計書 6章）
  const noAds = await query<{ code: string }>(
    `SELECT DISTINCT k.code FROM core.ad_sku_roles r JOIN core.skus k ON k.id = r.sku_id WHERE r.role = 'none' AND r.sku_id = ANY($1::bigint[])`,
    [ordered.map((l) => l.sku_id)],
  );
  if (noAds.length > 0) return { ok: false, message: `役割が「広告しない」の機種が入っています（${noAds.map((x) => x.code).join("・")}）。外すか、役割を変えてください。` };

  // Amazon のおすすめキーワード（取れなくても、売れた検索語句と Claude の案で進める）
  const rec = await recommendKeywords(userId, listingIds, deps.config === undefined ? adsConfigFromEnv() : deps.config, deps.f ?? fetch);
  const recs = rec.ok ? rec.keywords : [];
  // 今までの広告で注文につながった検索語句（いちばん新しい14日の集計。ASIN は除く）
  const proven = await query<{ term: string; orders: number; clicks: number }>(
    `SELECT search_term AS term, sum(orders)::int AS orders, sum(clicks)::int AS clicks
       FROM core.ad_search_term_stats
      WHERE ad_product = 'sp' AND period_end = (SELECT max(period_end) FROM core.ad_search_term_stats WHERE ad_product = 'sp')
        AND search_term !~* '^b0[0-9a-z]{8}$'
      GROUP BY search_term HAVING sum(orders) > 0 ORDER BY sum(orders) DESC, sum(clicks) DESC LIMIT 20`,
  );
  const { targetPct } = await targetAcosForSkus([...new Set(ordered.map((l) => l.sku_id))], now);
  // 1クリックの上限に使う、SP の直近30日の実績（アカウント全体）
  const [stats] = await query<{ clicks: number; orders: number; sales: number }>(
    `SELECT coalesce(sum(d.clicks), 0)::int AS clicks, coalesce(sum(d.orders), 0)::int AS orders, coalesce(sum(d.sales), 0)::bigint AS sales
       FROM core.ad_campaign_daily d JOIN core.ad_campaigns c ON c.campaign_id = d.campaign_id
      WHERE c.ad_product = 'sp' AND d.metric_date >= $1::date - 30`,
    [todayJst(now)],
  );
  const cap = maxCpc({ clicks: stats.clicks, orders: stats.orders, sales: Number(stats.sales) }, targetPct);

  // 商品ターゲティングの候補：Amazon のおすすめ（カテゴリ・商品）・自社のほかの機種・カタログで見つかったほかの会社の商品
  const notes: string[] = [];
  let ptr: Awaited<ReturnType<typeof recommendProductTargets>> | null = null;
  let competitors: CatalogItem[] = [];
  if (kinds.includes("product")) {
    ptr = await recommendProductTargets(userId, listingIds, deps.config === undefined ? adsConfigFromEnv() : deps.config, deps.f ?? fetch);
    if (!ptr.ok) return ptr;
    if (ptr.note) notes.push(ptr.note);
    const { avoidAsins, avoidBrands } = await rivalsForSkus(ordered.map((l) => l.sku_id));
    const found = await findCompetitors(ordered, recs.map((r) => r.keyword), deps.catalog === undefined ? defaultCatalog(env) : deps.catalog, notes);
    competitors = found.filter((c) => !avoidAsins.has(c.asin) && !sameBrand(c.brand, avoidBrands)); // 「当てない相手」は狙わない
  }

  const input: PlanInput = {
    products: ordered.map((l) => ({ sku: l.code, name: l.name, asin: l.asin, fulfillment: l.fulfillment })),
    amazonKeywords: recs,
    provenSearchTerms: proven,
    targetAcosPct: targetPct,
    kinds,
    ...(ptr?.ok ? { categories: ptr.categories, competitors, ownModels: ptr.own.map((o) => ({ asin: o.asin, sku: o.skuCode, name: o.name })) } : {}),
  };
  const inputJson = planInputJson(input);
  const r = await callClaude({ purpose: "ads_campaign_plan", prompt: PLAN_PROMPT, input: inputJson, maxTokens: 2500, actor: { kind: "user", userId } }, deps.claudeFetch ?? fetch, env);
  if (!r.ok) return { ok: false, message: `Claude に考えてもらえませんでした：${r.error}` };
  const answer = parsePlanAnswer(extractJson(r.text), input);
  if (!answer) return { ok: false, message: "Claude の答えの形が読めませんでした。もう一度押すか、自分で入れてください。" };
  // 考えの説明に、入力にない数字が出ていたら使わない（ルール5）
  const note = answer.note && numbersFromInput(answer.note, inputJson) ? answer.note : null;

  const nums = planNumbers(answer.keywords, recs, cap);
  const names = planNames(answer.label, todayJst(now).slice(0, 7));
  // スペック指名の語句（CPU・GPU の名前 ＋ PC を表す言葉。プログラムが機種の名前から作る。Claude の案とは別に数える。追加設計書 8章）
  //   GPU が読めた機種は、GPU ごとの広告グループ（スペック指名）に分ける。読めなければ、マニュアルの最初の広告グループに入れる
  const have = new Set(nums.keywords.map((k) => k.keyword.normalize("NFKC").toLowerCase()));
  const specs = ordered.map((l) => ({ l, spec: parseSpec(l.name) }));
  const byGpu = new Map<string, typeof specs>();
  for (const x of specs) if (x.spec.gpu) byGpu.set(x.spec.gpu, [...(byGpu.get(x.spec.gpu) ?? []), x]);
  const extraGroups: ExtraGroup[] = [...byGpu.entries()].slice(0, 10).map(([gpu, xs], i) => ({
    key: `gpu${i + 1}`,
    name: `${names.manual} ${gpu}`.slice(0, 120),
    listingIds: xs.map((x) => x.l.id),
    keywords: specKeywords(xs.map((x) => ({ gpu: x.spec.gpu, cpu: x.spec.cpu }))).filter((k) => !have.has(k.keyword.toLowerCase())),
  })).filter((g) => g.keywords.length > 0);
  const manualKeywords =
    extraGroups.length > 0
      ? nums.keywords
      : [...nums.keywords, ...specKeywords(specs.map((x) => x.spec)).filter((k) => !have.has(k.keyword.toLowerCase()))].slice(0, LIMITS.keywordsMax);
  const capText = cap === null ? "1クリックの上限：実績が少ないので付けていません" : `1クリックの上限：${cap}円（直近30日の平均の注文額 × 注文率 × 目標の ACOS）`;

  // 商品ターゲティングの狙う先：Claude が選んだカテゴリ・競合・自社の機種と、Amazon のおすすめの商品（上から10件）
  let targets: SpTarget[] = [];
  if (kinds.includes("product") && ptr?.ok) {
    const cat = new Map(ptr.categories.map((c) => [c.id, c]));
    const comp = new Map(competitors.map((c) => [c.asin, c]));
    const own = new Map(ptr.own.map((o) => [o.asin, o]));
    const list: SpTarget[] = [
      ...answer.categories.map((id): SpTarget => ({ type: "category", id, label: cat.get(id)?.name ?? "", source: "amazon", bid: null })),
      ...answer.competitors.map((asin): SpTarget => ({ type: "asin", id: asin, matchType: "PRODUCT_EXACT", label: (comp.get(asin)?.title ?? "").slice(0, 100), source: "competitor", bid: null })),
      ...answer.own.map((asin): SpTarget => ({ type: "asin", id: asin, matchType: "PRODUCT_EXACT", label: own.get(asin) ? `${own.get(asin)!.skuCode} ${own.get(asin)!.name}`.slice(0, 100) : "", source: "own", bid: null })),
      ...ptr.products.slice(0, 10).map((p): SpTarget => ({ type: "asin", id: p.asin, matchType: "PRODUCT_EXACT", label: p.theme, source: "amazon", bid: null })),
    ];
    const self = new Set(selfTargets(list, ordered.map((l) => l.asin)));
    const seen = new Set<string>();
    targets = list.filter((t) => {
      const key = `${t.type}:${t.id}`;
      if (self.has(t.id) || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (targets.length === 0) return { ok: false, message: `商品ターゲティングで狙う先が見つかりませんでした（${notes.join("／") || "候補がありません"}）。種類から商品ターゲティングを外すか、自分で入れてください。` };
  }

  const base = { listingId: listingIds[0], listingIds, defaultBid: nums.defaultBid, aiNote: note, aiCallId: r.aiCallId };
  const drafts = [
    ...(kinds.includes("auto") ? [{ ...base, targeting: "auto" as const, name: names.auto, dailyBudget: split.auto!, keywords: [] }] : []),
    ...(kinds.includes("manual") ? [{ ...base, targeting: "manual" as const, name: names.manual, dailyBudget: split.manual!, keywords: manualKeywords, extraGroups }] : []),
    ...(kinds.includes("product") ? [{ ...base, targeting: "product" as const, name: names.product, dailyBudget: split.product!, keywords: [], spTargets: targets }] : []),
  ];
  const saved = await saveSpDrafts(userId, drafts);
  if (!saved.ok) return saved;
  const budgetText = kinds.map((k) => `${{ auto: "オート", manual: "マニュアル", product: "商品ターゲティング" }[k]} ${split[k]}円`).join("・");
  const what = [
    kinds.includes("manual")
      ? extraGroups.length > 0
        ? `キーワード ${manualKeywords.length}個＋スペック指名の広告グループ ${extraGroups.length}つ（${extraGroups.reduce((a, g) => a + g.keywords.length, 0)}語）`
        : `キーワード ${manualKeywords.length}個（うちスペック指名 ${manualKeywords.length - nums.keywords.length}個）`
      : "",
    kinds.includes("product")
      ? `狙う先 ${targets.length}件（カテゴリ ${targets.filter((t) => t.type === "category").length}・競合 ${targets.filter((t) => t.source === "competitor").length}・自社 ${targets.filter((t) => t.source === "own").length}・おすすめの商品 ${targets.filter((t) => t.type === "asin" && t.source === "amazon").length}）`
      : "",
  ].filter(Boolean).join("、");
  return {
    ok: true,
    draftIds: saved.ids,
    message: `Claude の案で下書きを${drafts.length}つ作りました${what ? `（${what}）` : ""}。入札 ${nums.defaultBid}円はプログラムで計算し（${capText}）、1日の予算は${budgetText}に分けました。${notes.length ? `（${notes.join("／")}）` : ""}中身を確かめて「承認して作成」を押すと Amazon に作ります。`,
  };
}

function defaultCatalog(env: Record<string, string | undefined>): CatalogApi | null {
  const c = spApiConfigFromEnv(env);
  return c ? createSpApi(c) : null;
}

/**
 * 競合の候補：Amazon のおすすめキーワード（上から3つ。なければ機種名の頭）でカタログを探し、自社の ASIN・ブランドを外す。
 * 探せなかったときは、理由を notes に足して空で返す（ほかの狙う先で進める）
 */
async function findCompetitors(products: { asin: string; name: string }[], recKeywords: string[], catalog: CatalogApi | null, notes: string[]): Promise<CatalogItem[]> {
  if (!catalog) {
    notes.push("この環境では SP-API のカタログを探せないので、競合の商品は入れていません");
    return [];
  }
  const phrases = (recKeywords.length > 0 ? recKeywords : products.map((p) => p.name.split(/[\s/／]+/).slice(0, 3).join(" "))).filter(Boolean);
  const uniq = [...new Set(phrases.map((p) => p.trim()))].slice(0, 3);
  const lists: CatalogItem[][] = [];
  for (const q of uniq) {
    try {
      lists.push(await catalog.searchCatalog(q));
    } catch {
      notes.push(`カタログを「${q}」で探せませんでした`);
    }
  }
  const ownAsins = (await query<{ asin: string }>(`SELECT DISTINCT upper(asin) AS asin FROM core.amazon_listings`)).map((r) => r.asin);
  const [brand] = await query<{ brand: string | null }>(`SELECT brand FROM core.listing_settings WHERE id = 1`).catch(() => [] as { brand: string | null }[]);
  return competitorCandidates(lists, [...ownAsins, ...products.map((p) => p.asin)], brand?.brand ? [brand.brand] : []);
}
