// 自社商品と想定敵の広告の決まり（仕様書 F14）。DB・通信を使わないので、そのままテストできる。
//   ・自社商品：自社の出品のページと、自社のブランド名・シリーズ名の検索を狙う
//   ・想定敵：「当てる相手」の商品ページと、そのブランド名の検索を狙う。「当てない相手」は狙う先から外し、オートでは除外の案を出す
import type { DraftKeyword } from "@/lib/amazon-ads/create-calc";

export type Purpose = "own" | "rival";
export type Stance = "target" | "avoid";
export const STANCE_LABEL: Record<Stance, string> = { target: "当てる相手", avoid: "当てない相手" };
export type Rival = { id: number; scope: string; stance: Stance; kind: "asin" | "brand"; value: string; label: string };
export const RIVAL_LIMITS = { brandMin: 2, brandMax: 40, labelMax: 100 } as const;

const clean = (v: unknown) => (typeof v === "string" ? v.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim() : "");

/** 登録の入力を読む。相手は ASIN・Amazon の商品ページの URL・ブランド名のどれか */
export function parseRivalForm(f: { scope: unknown; stance: unknown; value: unknown; label: unknown }):
  | { ok: true; value: Omit<Rival, "id"> }
  | { ok: false; message: string } {
  const scope = f.scope === "all" || (typeof f.scope === "string" && /^series:\d{1,18}$/.test(f.scope)) ? f.scope : null;
  if (!scope) return { ok: false, message: "対象のシリーズを選んでください。" };
  if (f.stance !== "target" && f.stance !== "avoid") return { ok: false, message: "「当てる相手」か「当てない相手」を選んでください。" };
  const raw = clean(f.value);
  const label = clean(f.label).slice(0, RIVAL_LIMITS.labelMax);
  const asin = /^https?:\/\//i.test(raw) ? /\/(?:dp|gp\/product)\/(B0[0-9A-Z]{8})(?![0-9A-Z])/i.exec(raw)?.[1] : /^B0[0-9A-Z]{8}$/i.test(raw) ? raw : undefined;
  if (asin) return { ok: true, value: { scope, stance: f.stance, kind: "asin", value: asin.toUpperCase(), label } };
  if (/^https?:\/\//i.test(raw)) return { ok: false, message: "この URL から ASIN を読めませんでした。ASIN（B0…の10文字）を入れてください。" };
  if (raw.length < RIVAL_LIMITS.brandMin || raw.length > RIVAL_LIMITS.brandMax) return { ok: false, message: `ASIN（B0…の10文字）か、ブランド名（${RIVAL_LIMITS.brandMin}〜${RIVAL_LIMITS.brandMax}文字）を入れてください。` };
  return { ok: true, value: { scope, stance: f.stance, kind: "brand", value: raw, label } };
}

export type RivalSet = { asins: { asin: string; label: string }[]; brands: string[]; avoidAsins: Set<string>; avoidBrands: string[] };

/**
 * 広告する機種のシリーズに効く相手。同じ相手が全体とシリーズの両方にあれば、シリーズの登録を使う。
 * 複数のシリーズで食いちがえば「当てない」を取る（狙いたくない相手に出さない側）
 */
export function rivalsFor(rivals: Rival[], seriesKeys: string[]): RivalSet {
  const keyOf = (r: Rival) => `${r.kind}:${r.value.toLowerCase()}`;
  const target = new Map<string, Rival>();
  const avoid = new Map<string, Rival>();
  for (const s of seriesKeys.length > 0 ? new Set(seriesKeys) : ["all"]) {
    const eff = new Map<string, Rival>();
    for (const r of rivals) if (r.scope === "all") eff.set(keyOf(r), r);
    for (const r of rivals) if (r.scope === s) eff.set(keyOf(r), r);
    for (const [k, r] of eff) (r.stance === "target" ? target : avoid).set(k, r);
  }
  for (const k of avoid.keys()) target.delete(k);
  const of = (m: Map<string, Rival>, kind: Rival["kind"]) => [...m.values()].filter((r) => r.kind === kind);
  return {
    asins: of(target, "asin").map((r) => ({ asin: r.value, label: r.label })),
    brands: of(target, "brand").map((r) => r.value),
    avoidAsins: new Set(of(avoid, "asin").map((r) => r.value)),
    avoidBrands: of(avoid, "brand").map((r) => r.value),
  };
}

/** 商品のブランドが、登録したブランドのどれかと同じか（全角半角・大文字小文字・空白をそろえる） */
export function sameBrand(brand: string, list: string[]): boolean {
  const n = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  return brand !== "" && list.some((b) => n(b) === n(brand));
}

function keywords(list: [string, DraftKeyword["matchType"]][]): DraftKeyword[] {
  const out: DraftKeyword[] = [];
  for (const [k, matchType] of list) {
    const keyword = clean(k);
    if (keyword.length >= 2 && keyword.length <= 80 && !out.some((x) => x.keyword.toLowerCase() === keyword.toLowerCase())) out.push({ keyword, matchType, bid: null });
  }
  return out;
}

/** 自社の名前の検索：ブランド名はフレーズ一致。シリーズ名は一般の言葉のこともあるので、ブランド名か「ゲーミングPC」を付ける */
export function ownKeywords(brand: string, seriesNames: string[]): DraftKeyword[] {
  return keywords([[brand, "PHRASE"], ...seriesNames.flatMap((s): [string, DraftKeyword["matchType"]][] => [[`${s} ゲーミングPC`, "PHRASE"], [`${brand} ${s}`, "EXACT"]])]).slice(0, 200);
}

/** 想定敵のブランド名の検索：名前だけは完全一致、「ゲーミングPC」「デスクトップ」付きはフレーズ一致 */
export function rivalKeywords(brands: string[]): DraftKeyword[] {
  return keywords(brands.flatMap((b): [string, DraftKeyword["matchType"]][] => [[b, "EXACT"], [`${b} ゲーミングPC`, "PHRASE"], [`${b} デスクトップ`, "PHRASE"]])).slice(0, 200);
}
