import "server-only";
import { decodeReport } from "@/lib/amazon/listings-report-calc";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { nextShipmentMonth, parseShipmentReport, shipmentReportRange, type ShipmentRequest } from "@/lib/amazon/shipment-report-calc";
import { SpApiError, type ReportsApi } from "@/lib/amazon/sp-api";
import { query, withActor } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { completeTask, findOpenTask, type Actor } from "@/lib/tasks";

// FBA のお客様への出荷（発送日）の取り込み（仕様書 F4。読むだけ）。
//   ・毎時の FBA の取り込みのついでに1歩すすめる：待っているレポートがあれば様子を見て取り込む。なければ、次の月を頼む
//   ・同じ発送は入れ直しても増えない。レポートの中身（配送先が入る）は、ログにもエラーにも出さない
//   ・取れないと、保証の期限が分からず、登録も受けられない。失敗したら ToDo で知らせ、次に取れたら閉じる

const SYSTEM: Actor = { kind: "system" };
const TYPE = "GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA" as const;
const STALE_HOURS = 6;
const TASK_REF = "amazon-fba-shipments";

export type ShipmentStep = { status: "requested" | "waiting" | "imported" | "failed" | "fresh"; month?: string; rows?: number; message: string };

export async function stepShipmentImport(api: ReportsApi, now: Date = new Date()): Promise<ShipmentStep> {
  const requests = await query<ShipmentRequest & { id: number; reportId: string }>(
    `SELECT id::int AS id, report_id AS "reportId", data_date::text AS month, status, requested_at AS "requestedAt"
       FROM core.amazon_report_requests WHERE report_type = $1 ORDER BY id DESC`,
    [TYPE],
  );
  const pending = requests.find((r) => r.status === "pending");
  if (!pending) {
    const month = nextShipmentMonth(todayJst(now), now, requests);
    return month ? request(api, month, now) : { status: "fresh", message: "FBA の発送日は読み込み済みです。" };
  }

  const { id, month } = pending;
  const r = await api.getReport(pending.reportId);
  // 出荷が1件もない月は、Amazon がレポートを取り消す（こちらから取り消すことはない）
  if (r.status === "CANCELLED") return finish(id, month, [], 0, now);
  if (r.status === "FATAL") return fail(id, month, "Amazon でレポートを作れませんでした", now);
  if (r.status !== "DONE" || !r.documentId) {
    if (now.getTime() - pending.requestedAt.getTime() > STALE_HOURS * 3_600_000) return fail(id, month, `${STALE_HOURS}時間たってもできませんでした`, now);
    return { status: "waiting", month, message: "Amazon が FBA の出荷レポートを作っています。" };
  }
  const report = parseShipmentReport(decodeReport(await api.downloadReport(r.documentId)));
  if (!report) return fail(id, month, "レポートの見出しに、注文番号・SKU・発送日・数の欄がありません", now);
  if (report.rows.length === 0 && report.skipped > 0) return fail(id, month, `${report.skipped}行のどれも読めませんでした`, now);
  return finish(id, month, report.rows, report.skipped, now);
}

async function request(api: ReportsApi, month: string, now: Date): Promise<ShipmentStep> {
  let reportId: string;
  try {
    reportId = await api.createReport(TYPE, shipmentReportRange(month, now));
  } catch (e) {
    if (!(e instanceof SpApiError)) throw e;
    return fail(null, month, `レポートを頼めませんでした：${e.message}`, now);
  }
  await withActor(SYSTEM, (c) =>
    c.query(`INSERT INTO core.amazon_report_requests (report_type, report_id, status, requested_at, data_date) VALUES ($1, $2, 'pending', $3, $4)`, [TYPE, reportId, now, month]),
  );
  return { status: "requested", month, message: `FBA の出荷レポート（${month.slice(0, 7)}）を頼みました。` };
}

async function finish(id: number, month: string, rows: NonNullable<ReturnType<typeof parseShipmentReport>>["rows"], skipped: number, now: Date): Promise<ShipmentStep> {
  await withActor(SYSTEM, async (c) => {
    await c.query(
      `INSERT INTO core.fba_customer_shipments (order_no, seller_sku, shipped_at, qty)
       SELECT * FROM unnest($1::text[], $2::text[], $3::timestamptz[], $4::int[])
       ON CONFLICT (order_no, seller_sku, shipped_at) DO UPDATE SET qty = EXCLUDED.qty WHERE fba_customer_shipments.qty <> EXCLUDED.qty`,
      [rows.map((x) => x.orderNo), rows.map((x) => x.sellerSku), rows.map((x) => x.shippedAt), rows.map((x) => x.qty)],
    );
    await c.query(`UPDATE core.amazon_report_requests SET status = 'done', finished_at = $2, rows_read = $3, error = $4 WHERE id = $1`, [
      id, now, rows.length, skipped > 0 ? `${skipped}行を読めませんでした` : null,
    ]);
    const task = await findOpenTask(c, "system", TASK_REF);
    if (task) await completeTask(c, SYSTEM, task.id, "FBA の発送日を読み込めた");
  });
  return { status: "imported", month, rows: rows.length, message: `FBA の発送（${month.slice(0, 7)}）を ${rows.length} 件読み込みました。` };
}

/** id が null なら、頼むところで失敗した */
async function fail(id: number | null, month: string, error: string, now: Date): Promise<ShipmentStep> {
  await withActor(SYSTEM, async (c) => {
    if (id === null)
      await c.query(
        `INSERT INTO core.amazon_report_requests (report_type, report_id, status, requested_at, finished_at, error, data_date) VALUES ($1, 'none', 'failed', $2, $2, $3, $4)`,
        [TYPE, now, error.slice(0, 300), month],
      );
    else await c.query(`UPDATE core.amazon_report_requests SET status = 'failed', finished_at = $2, error = $3 WHERE id = $1`, [id, now, error.slice(0, 300)]);
    await notifyOnce(
      c,
      TASK_REF,
      "FBA の発送日を Amazon から取り込めません",
      `${month.slice(0, 7)} の出荷レポート：${error}。1日おいて自動でやり直し、取り込めたらこの ToDo は閉じます。続くと、FBA で売れた分の保証の期限が分かりません。`,
    );
  });
  return { status: "failed", month, message: `FBA の発送日を取り込めませんでした：${error}` };
}
