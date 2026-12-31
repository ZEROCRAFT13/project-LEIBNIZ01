// 「新しい広告」で出品をシリーズごとに選ぶための計算。DB・通信を使わないので、画面からもテストからもそのまま使える。
//   ・シリーズは出品台帳（F15）のもの。台帳にない出品は、小物（部品の出品）ならひとまとめ、PC なら SKU の頭の記号で分ける

import type { SkuRole } from "@/lib/amazon-ads/policy-calc";

export type PickListing = {
  id: number;
  skuCode: string;
  skuName: string;
  sellerSku: string;
  asin: string;
  fulfillment: string;
  kind: string;
  /** 機種の役割（決めていなければ normal） */
  role: SkuRole;
  /** 出品台帳のシリーズの名前（台帳になければ null） */
  seriesName: string | null;
};
export type PickGroup = { key: string; label: string; ids: string[] };
export type PickSort = "sku" | "name" | "picked";

const OTHER = { key: "other", label: "その他" };

/**
 * SKU からシリーズの記号を読む。例 LX-MEIR5F-5060-16D5 → MEI
 * ブランドの記号の次の区切りの、数字の前の英字。続く CPU の記号（R5・I7・U7 など）は除く。2文字以下は記号とみなさない（G5060 など）
 */
export function seriesMark(skuCode: string): string | null {
  const seg = skuCode.toUpperCase().split(/[-_]/)[1] ?? "";
  const m = /^([A-Z]+?)(?:[RIU][3579](?![0-9]).*|[0-9].*)?$/.exec(seg);
  return m && m[1].length >= 3 ? m[1] : null;
}

function groupOf(l: PickListing): { key: string; label: string } {
  if (l.seriesName) return { key: `series:${l.seriesName}`, label: l.seriesName };
  if (l.kind === "parts") return { key: "parts", label: "小物" };
  const mark = seriesMark(l.skuCode);
  return mark ? { key: `mark:${mark}`, label: mark } : OTHER;
}

/** シリーズごとのまとまり（出品の多い順。「その他」は最後） */
export function groupListings(listings: PickListing[]): PickGroup[] {
  const map = new Map<string, PickGroup>();
  for (const l of listings) {
    const g = groupOf(l);
    const cur = map.get(g.key) ?? { ...g, ids: [] };
    cur.ids.push(String(l.id));
    map.set(g.key, cur);
  }
  const last = (g: PickGroup) => Number(g.key === OTHER.key);
  return [...map.values()].sort((a, b) => last(a) - last(b) || b.ids.length - a.ids.length || a.label.localeCompare(b.label, "ja"));
}

const norm = (s: string) => s.normalize("NFKC").toLowerCase();

/** 探す欄の文字を分ける：ASIN（貼り付けた一覧。空白・改行・コンマで区切る）と、ふつうの言葉 */
export function parseSearch(text: string): { asins: string[]; words: string[] } {
  const all = norm(text).split(/[\s,、]+/).filter(Boolean);
  const isAsin = (w: string) => /^b0[a-z0-9]{8}$/.test(w);
  return { asins: [...new Set(all.filter(isAsin))], words: all.filter((w) => !isAsin(w)) };
}

/** 貼り付けた ASIN のうち、広告できる出品にないもの */
export function unknownAsins(listings: PickListing[], text: string): string[] {
  const have = new Set(listings.map((l) => norm(l.asin)));
  return parseSearch(text).asins.filter((a) => !have.has(a)).map((a) => a.toUpperCase());
}

/** シリーズと言葉（空白で区切ると、すべて含むもの。ASIN は、どれかに合うもの）で絞り込み、並べ替える */
export function filterListings<T extends PickListing>(listings: T[], o: { group: PickGroup | null; text: string; sort: PickSort; picks: string[] }): T[] {
  const ids = o.group ? new Set(o.group.ids) : null;
  const { asins, words } = parseSearch(o.text);
  const picked = new Set(o.picks);
  const bySku = (a: T, b: T) => a.skuCode.localeCompare(b.skuCode, "ja", { numeric: true }) || a.fulfillment.localeCompare(b.fulfillment);
  return listings
    .filter((l) => {
      if (ids && !ids.has(String(l.id))) return false;
      if (asins.length > 0 && !asins.includes(norm(l.asin))) return false;
      const hay = norm([l.skuCode, l.sellerSku, l.asin, l.skuName, l.fulfillment, l.seriesName ?? ""].join(" "));
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => {
      if (o.sort === "name") return a.skuName.localeCompare(b.skuName, "ja", { numeric: true }) || bySku(a, b);
      if (o.sort === "picked") return Number(picked.has(String(b.id))) - Number(picked.has(String(a.id))) || bySku(a, b);
      return bySku(a, b);
    });
}

/** いまの選択に足す。上限を超える分は足さず、数を返す */
export function addPicks(picks: string[], ids: string[], max: number): { picks: string[]; dropped: number } {
  const add = ids.filter((id) => !picks.includes(id));
  const room = Math.max(0, max - picks.length);
  return { picks: [...picks, ...add.slice(0, room)], dropped: Math.max(0, add.length - room) };
}
