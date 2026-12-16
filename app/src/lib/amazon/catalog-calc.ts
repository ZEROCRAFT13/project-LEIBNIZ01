// Amazon のカタログ検索（SP-API Catalog Items 2022-04-01）の返事を読む。DB・通信を使わないので、そのままテストできる。
//   ・広告の商品ターゲティングで、競合の商品（実在する ASIN）の候補を集めるのに使う（ルール6：SP-API だけで読む）
//   ・自社の出品（ASIN）と、自社のブランドの商品は候補から外す

export type CatalogItem = { asin: string; title: string; brand: string };

const ASIN_RE = /^B0[0-9A-Z]{8}$/;

export function parseCatalogSearch(body: unknown): CatalogItem[] {
  const items = (body as { items?: unknown } | null)?.items;
  const out: CatalogItem[] = [];
  for (const x of Array.isArray(items) ? items : []) {
    const o = (x ?? {}) as { asin?: unknown; summaries?: unknown };
    const asin = typeof o.asin === "string" ? o.asin.toUpperCase() : "";
    if (!ASIN_RE.test(asin) || out.some((i) => i.asin === asin)) continue;
    const s = (Array.isArray(o.summaries) ? o.summaries[0] : null) as { itemName?: unknown; brand?: unknown; brandName?: unknown } | null;
    const title = typeof s?.itemName === "string" ? s.itemName.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, 150) : "";
    const brandRaw = typeof s?.brand === "string" ? s.brand : typeof s?.brandName === "string" ? s.brandName : "";
    out.push({ asin, title, brand: brandRaw.normalize("NFKC").trim().slice(0, 60) });
  }
  return out;
}

/** 競合の候補：自社の ASIN と自社のブランドを外し、重なりをまとめて max 件まで */
export function competitorCandidates(lists: CatalogItem[][], ownAsins: string[], ownBrands: string[], max = 40): CatalogItem[] {
  const own = new Set(ownAsins.map((a) => a.toUpperCase()));
  const norm = (b: string) => b.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
  const brands = new Set(ownBrands.map(norm).filter(Boolean));
  // 検索に自社の ASIN が出ていたら、そのブランドも自社のもの
  for (const l of lists) for (const i of l) if (own.has(i.asin) && i.brand) brands.add(norm(i.brand));
  const out: CatalogItem[] = [];
  // 検索ごとに上から順に混ぜる（1つの検索だけに偏らない）
  for (let r = 0; out.length < max; r++) {
    let any = false;
    for (const l of lists) {
      const i = l[r];
      if (!i) continue;
      any = true;
      if (own.has(i.asin) || (i.brand && brands.has(norm(i.brand))) || !i.title || out.some((x) => x.asin === i.asin)) continue;
      out.push(i);
      if (out.length >= max) break;
    }
    if (!any) break;
  }
  return out;
}
