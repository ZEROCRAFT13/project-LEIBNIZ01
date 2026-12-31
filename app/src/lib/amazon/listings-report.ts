import "server-only";
import { decodeReport, likelyParent, parseListingsReport, suggestSku } from "@/lib/amazon/listings-report-calc";
import { SpApiError, type ReportsApi } from "@/lib/amazon/sp-api";
import { query, withActor, type Actor } from "@/lib/db";
import { setAmazonListings } from "@/lib/skus";

// Amazon の出品詳細レポートの取り込み（SP-API の Reports API。読むだけ）。
//   ・毎時の FBA の取り込みのついでに動く：頼んだレポートがあれば様子を見て、できていれば取り込む。なければ、前の取り込みから20時間たっていれば頼む
//   ・画面の「今すぐ読み込む」は、頼んで1分ほど待ち、できていれば取り込む
//   ・取り込むのは core.amazon_report_listings まで。機種へのひもづけは人が画面で決める（在庫・自社出荷の ToDo につながるため）

const SYSTEM: Actor = { kind: "system" };
const TYPE = "GET_MERCHANT_LISTINGS_ALL_DATA" as const;
const REFRESH_HOURS = 20;
const STALE_HOURS = 2;

export type ListingsImportResult = { status: "requested" | "waiting" | "imported" | "failed" | "fresh"; rows?: number; message: string };

/** 1歩すすめる（頼む・様子を見る・取り込む）。force なら新しく頼む（待っているものがあればそれを待つ） */
export async function stepListingsImport(api: ReportsApi, opts: { force?: boolean; now?: Date } = {}): Promise<ListingsImportResult> {
  const now = opts.now ?? new Date();
  const [pending] = await query<{ id: number; report_id: string; requested_at: Date }>(
    `SELECT id::int AS id, report_id, requested_at FROM core.amazon_report_requests WHERE report_type = $1 AND status = 'pending' ORDER BY id DESC LIMIT 1`,
    [TYPE],
  );
  if (pending) return checkAndImport(api, pending, now);
  const [last] = await query<{ finished_at: Date }>(
    `SELECT finished_at FROM core.amazon_report_requests WHERE report_type = $1 AND status = 'done' ORDER BY id DESC LIMIT 1`,
    [TYPE],
  );
  if (!opts.force && last && now.getTime() - last.finished_at.getTime() < REFRESH_HOURS * 3_600_000) return { status: "fresh", message: "出品は最近読み込みました。" };
  const reportId = await api.createReport(TYPE);
  await withActor(SYSTEM, (c) =>
    c.query(`INSERT INTO core.amazon_report_requests (report_type, report_id, status, requested_at) VALUES ($1, $2, 'pending', $3)`, [TYPE, reportId, now]),
  );
  return { status: "requested", message: "Amazon に出品詳細レポートを頼みました。数分でできます。" };
}

async function checkAndImport(api: ReportsApi, p: { id: number; report_id: string; requested_at: Date }, now: Date): Promise<ListingsImportResult> {
  const fail = async (error: string): Promise<ListingsImportResult> => {
    await withActor(SYSTEM, (c) =>
      c.query(`UPDATE core.amazon_report_requests SET status = 'failed', finished_at = $2, error = $3 WHERE id = $1`, [p.id, now, error.slice(0, 300)]),
    );
    return { status: "failed", message: `出品詳細レポートを取れませんでした：${error}` };
  };
  const r = await api.getReport(p.report_id);
  if (r.status === "CANCELLED" || r.status === "FATAL") return fail(r.status === "CANCELLED" ? "Amazon が取り消しました（出品がないときにもなります）" : "Amazon でレポートを作れませんでした");
  if (r.status !== "DONE" || !r.documentId) {
    if (now.getTime() - p.requested_at.getTime() > STALE_HOURS * 3_600_000) return fail("2時間たってもできませんでした");
    return { status: "waiting", message: "Amazon がレポートを作っています。少し待ってください。" };
  }
  const { rows, skipped } = parseListingsReport(decodeReport(await api.downloadReport(r.documentId)));
  await withActor(SYSTEM, async (c) => {
    for (const x of rows) {
      await c.query(
        `INSERT INTO core.amazon_report_listings (seller_sku, asin, item_name, fulfillment, status, price, quantity, open_date, first_seen_at, seen_at, gone_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9, NULL)
         ON CONFLICT (seller_sku) DO UPDATE SET asin = EXCLUDED.asin, item_name = EXCLUDED.item_name, fulfillment = EXCLUDED.fulfillment,
           status = EXCLUDED.status, price = EXCLUDED.price, quantity = EXCLUDED.quantity, open_date = EXCLUDED.open_date, seen_at = EXCLUDED.seen_at, gone_at = NULL`,
        [x.sellerSku, x.asin, x.itemName, x.fulfillment, x.status, x.price, x.quantity, x.openDate, now],
      );
    }
    // 今回のレポートになかった出品は「消えた」にする（行がひとつも読めなかったときは、何もしない）
    if (rows.length > 0) {
      await c.query(`UPDATE core.amazon_report_listings SET gone_at = $2 WHERE gone_at IS NULL AND NOT (seller_sku = ANY($1))`, [rows.map((x) => x.sellerSku), now]);
    }
    await c.query(`UPDATE core.amazon_report_requests SET status = 'done', finished_at = $2, rows_read = $3 WHERE id = $1`, [p.id, now, rows.length]);
  });
  const bad = skipped.slice(0, 5).map((x) => x.asin ?? (x.sellerSku.slice(0, 40) || "SKU なし"));
  const note = skipped.length > 0 ? `セラー SKU の形が合わず読めなかった出品が ${skipped.length} 件あります（${bad.join("、")}${skipped.length > bad.length ? " ほか" : ""}）。` : "";
  return { status: "imported", rows: rows.length, message: `出品を ${rows.length} 件読み込みました。${note}` };
}

/** 画面の「今すぐ読み込む」：頼んで、できるまで少し待つ（10秒おきに6回まで） */
export async function importListingsNow(api: ReportsApi, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))): Promise<ListingsImportResult> {
  try {
    let r = await stepListingsImport(api, { force: true });
    for (let i = 0; i < 6 && (r.status === "requested" || r.status === "waiting"); i++) {
      await sleep(10_000);
      r = await stepListingsImport(api);
    }
    if (r.status === "waiting" || r.status === "requested") return { status: "waiting", message: "Amazon がまだレポートを作っています。数分後に画面を読み直すと出ます（毎時の処理でも取り込みます）。" };
    return r;
  } catch (e) {
    return { status: "failed", message: e instanceof SpApiError ? e.message : "Amazon に接続できませんでした。" };
  }
}

// ---------- 画面 ----------

export type ImportedListing = {
  sellerSku: string;
  asin: string | null;
  itemName: string | null;
  fulfillment: "fba" | "fbm";
  status: string | null;
  price: number | null;
  quantity: number | null;
  gone: boolean;
  parent: boolean;
  /** もう機種にひもづいていれば、その機種 */
  registered: { skuId: number; code: string } | null;
  /** ひもづける機種の提案 */
  suggestion: { skuId: number; code: string; conflict: string | null } | null;
};

export async function listImportedListings(): Promise<{ rows: ImportedListing[]; skus: { id: number; code: string; name: string }[]; lastImport: Date | null; pending: boolean }> {
  const [rows, skus, listings, [last], [pend]] = await Promise.all([
    query<{ seller_sku: string; asin: string | null; item_name: string | null; fulfillment: "fba" | "fbm"; status: string | null; price: number | null; quantity: number | null; gone_at: Date | null }>(
      `SELECT seller_sku, asin, item_name, fulfillment, status, price, quantity, gone_at FROM core.amazon_report_listings ORDER BY gone_at NULLS FIRST, seller_sku`,
    ),
    query<{ id: number; code: string; name: string }>(`SELECT id::int AS id, code, name FROM core.skus WHERE active ORDER BY code`),
    query<{ sku_id: number; code: string; seller_sku: string; fulfillment: string }>(
      `SELECT l.sku_id::int AS sku_id, s.code, l.seller_sku, l.fulfillment FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id WHERE l.active`,
    ),
    query<{ finished_at: Date }>(`SELECT finished_at FROM core.amazon_report_requests WHERE report_type = $1 AND status = 'done' ORDER BY id DESC LIMIT 1`, [TYPE]),
    query<{ n: number }>(`SELECT count(*)::int AS n FROM core.amazon_report_requests WHERE report_type = $1 AND status = 'pending'`, [TYPE]),
  ]);
  const bySeller = new Map(listings.map((l) => [l.seller_sku, l]));
  return {
    rows: rows.map((r) => {
      const reg = bySeller.get(r.seller_sku);
      const parent = likelyParent(r);
      const sug = !reg && !parent && r.asin ? suggestSku(r.seller_sku, skus) : null;
      const other = sug ? listings.find((l) => l.sku_id === sug.id && l.fulfillment === r.fulfillment) : undefined;
      return {
        sellerSku: r.seller_sku,
        asin: r.asin,
        itemName: r.item_name,
        fulfillment: r.fulfillment,
        status: r.status,
        price: r.price,
        quantity: r.quantity,
        gone: r.gone_at !== null,
        parent,
        registered: reg ? { skuId: reg.sku_id, code: reg.code } : null,
        suggestion: sug ? { skuId: sug.id, code: sug.code, conflict: other ? `この機種には別の${r.fulfillment.toUpperCase()}の出品（${other.seller_sku}）があります` : null } : null,
      };
    }),
    skus,
    lastImport: last?.finished_at ?? null,
    pending: pend.n > 0,
  };
}

/**
 * 取り込んだ出品を機種にひもづける（人の操作）。もう一方の出荷方法の出品はそのまま残す。
 * 同じ出荷方法の別の出品がその機種にあれば、入れ替えない（機種の画面で入れ替える）
 */
export async function registerReportListing(userId: number, sellerSku: string, skuId: number): Promise<{ ok: boolean; message: string }> {
  const [r] = await query<{ asin: string | null; fulfillment: "fba" | "fbm"; gone_at: Date | null }>(
    `SELECT asin, fulfillment, gone_at FROM core.amazon_report_listings WHERE seller_sku = $1`,
    [sellerSku],
  );
  if (!r) return { ok: false, message: "その出品は読み込んでいません。" };
  if (!r.asin) return { ok: false, message: "その出品には ASIN がありません。" };
  if (r.gone_at) return { ok: false, message: "その出品は Amazon にもうありません。" };
  const cur = await query<{ fulfillment: "fba" | "fbm"; seller_sku: string; asin: string }>(
    `SELECT fulfillment, seller_sku, asin FROM core.amazon_listings WHERE sku_id = $1 AND active`,
    [skuId],
  );
  const same = cur.find((l) => l.fulfillment === r.fulfillment);
  if (same && same.seller_sku !== sellerSku)
    return { ok: false, message: `この機種には別の${r.fulfillment.toUpperCase()}の出品（${same.seller_sku}）があります。入れ替えるときは「設定 → 機種」の画面で直してください。` };
  const used = await query<{ code: string }>(
    `SELECT s.code FROM core.amazon_listings l JOIN core.skus s ON s.id = l.sku_id WHERE l.seller_sku = $1 AND l.sku_id <> $2`,
    [sellerSku, skuId],
  );
  if (used.length > 0) return { ok: false, message: `そのセラー SKU は、機種 ${used[0].code} で使っています（使っていない出品も含む）。` };
  const keep = (k: "fba" | "fbm") => {
    const l = cur.find((x) => x.fulfillment === k);
    return l ? { sellerSku: l.seller_sku, asin: l.asin } : null;
  };
  const fba = r.fulfillment === "fba" ? { sellerSku, asin: r.asin } : keep("fba");
  const fbm = r.fulfillment === "fbm" ? { sellerSku, asin: r.asin } : keep("fbm");
  const res = await setAmazonListings(userId, skuId, { fulfillment: fba && fbm ? "both" : fba ? "fba" : "fbm", fba, fbm });
  return res.ok ? { ok: true, message: `${sellerSku} を機種にひもづけました。` } : { ok: false, message: res.message };
}

/** 提案どおりにまとめてひもづける（提案があり、ぶつからないものだけ） */
export async function registerSuggested(userId: number): Promise<{ ok: boolean; message: string }> {
  const { rows } = await listImportedListings();
  const todo = rows.filter((r) => !r.registered && !r.gone && r.suggestion && !r.suggestion.conflict);
  let done = 0;
  const failed: string[] = [];
  const usedPairs = new Set<string>();
  for (const r of todo) {
    // 同じ機種・同じ出荷方法に2つ提案があれば、どちらもひもづけない（人が選ぶ）
    const key = `${r.suggestion!.skuId}:${r.fulfillment}`;
    if (todo.filter((x) => `${x.suggestion!.skuId}:${x.fulfillment}` === key).length > 1) {
      if (!usedPairs.has(key)) failed.push(`${r.suggestion!.code}（${r.fulfillment.toUpperCase()}）に出品が2つ以上あります`);
      usedPairs.add(key);
      continue;
    }
    const x = await registerReportListing(userId, r.sellerSku, r.suggestion!.skuId);
    if (x.ok) done += 1;
    else failed.push(`${r.sellerSku}：${x.message}`);
  }
  if (todo.length === 0) return { ok: false, message: "提案どおりにひもづけられる出品はありません。" };
  return { ok: failed.length === 0, message: `${done}件ひもづけました。${failed.length > 0 ? `ひもづけなかったもの：${failed.slice(0, 5).join("／")}` : ""}` };
}
