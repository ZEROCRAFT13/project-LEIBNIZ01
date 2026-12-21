import "server-only";
import { decodeReport } from "@/lib/amazon/listings-report-calc";
import { nextTrafficDay, parseTrafficReport, trafficReportOptions } from "@/lib/amazon/traffic-report-calc";
import { SpApiError, type ReportsApi } from "@/lib/amazon/sp-api";
import { query, withActor, type Actor } from "@/lib/db";
import { todayJst } from "@/lib/format";

// ビジネスレポート（売上・トラフィック）の取り込み（広告運用 追加設計書 9章。読むだけ）。
//   ・毎時の FBA の取り込みのついでに1歩すすめる：待っているレポートがあれば様子を見て取り込む。なければ、まだの日を1日ぶん頼む
//   ・きのうを先に、そのあと60日前まで1日ずつさかのぼる。その日の行は入れ替える
//   ・Brand Analytics のロールがない・頼めないときは、記録して次の日にやり直す（ほかの取り込みは止めない）

const SYSTEM: Actor = { kind: "system" };
const TYPE = "GET_SALES_AND_TRAFFIC_REPORT" as const;
const STALE_HOURS = 6;
const KEEP_DAYS = 400;

export type TrafficStep = { status: "requested" | "waiting" | "imported" | "failed" | "fresh" | "unavailable"; day?: string; rows?: number; message: string };

export async function stepTrafficImport(api: ReportsApi, now: Date = new Date()): Promise<TrafficStep> {
  const [pending] = await query<{ id: number; report_id: string; requested_at: Date; day: string }>(
    `SELECT id::int AS id, report_id, requested_at, data_date::text AS day FROM core.amazon_report_requests WHERE report_type = $1 AND status = 'pending' ORDER BY id DESC LIMIT 1`,
    [TYPE],
  );
  const finish = (id: number, status: "done" | "failed", rows: number | null, error: string | null) =>
    withActor(SYSTEM, (c) => c.query(`UPDATE core.amazon_report_requests SET status = $2, finished_at = $3, rows_read = $4, error = $5 WHERE id = $1`, [id, status, now, rows, error]));
  if (pending) {
    const r = await api.getReport(pending.report_id);
    if (r.status === "CANCELLED" || r.status === "FATAL") {
      await finish(pending.id, "failed", null, r.status === "CANCELLED" ? "Amazon が取り消しました" : "Amazon でレポートを作れませんでした");
      return { status: "failed", day: pending.day, message: "ビジネスレポートを取れませんでした。" };
    }
    if (r.status !== "DONE" || !r.documentId) {
      if (now.getTime() - pending.requested_at.getTime() > STALE_HOURS * 3_600_000) {
        await finish(pending.id, "failed", null, `${STALE_HOURS}時間たってもできなかった`);
        return { status: "failed", day: pending.day, message: "ビジネスレポートができませんでした。" };
      }
      return { status: "waiting", day: pending.day, message: "Amazon がビジネスレポートを作っています。" };
    }
    const { rows } = parseTrafficReport(decodeReport(await api.downloadReport(r.documentId)));
    await withActor(SYSTEM, async (c) => {
      await c.query(`DELETE FROM core.asin_traffic_daily WHERE metric_date = $1`, [pending.day]);
      // 同じ ASIN が2行あれば足してから入れる
      const byAsin = new Map<string, (typeof rows)[number]>();
      for (const x of rows) {
        const a = byAsin.get(x.asin);
        byAsin.set(x.asin, a ? { ...a, sessions: a.sessions + x.sessions, pageViews: a.pageViews + x.pageViews, units: a.units + x.units, sales: a.sales + x.sales } : x);
      }
      for (const x of byAsin.values())
        await c.query(
          `INSERT INTO core.asin_traffic_daily (metric_date, asin, parent_asin, sessions, page_views, units, sales) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [pending.day, x.asin, x.parentAsin, x.sessions, x.pageViews, x.units, x.sales],
        );
      await c.query(`DELETE FROM core.asin_traffic_daily WHERE metric_date < ($1::date - $2::int)`, [todayJst(now), KEEP_DAYS]);
      await c.query(`UPDATE core.amazon_report_requests SET status = 'done', finished_at = $2, rows_read = $3 WHERE id = $1`, [pending.id, now, rows.length]);
    });
    return { status: "imported", day: pending.day, rows: rows.length, message: `ビジネスレポート（${pending.day}）を ${rows.length} 件読み込みました。` };
  }
  const today = todayJst(now);
  // できた日と、きょう失敗した日はもう頼まない（失敗した日は次の日にやり直す）
  const asked = new Set(
    (
      await query<{ d: string }>(
        `SELECT data_date::text AS d FROM core.amazon_report_requests
          WHERE report_type = $1 AND (status = 'done' OR (status = 'failed' AND requested_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Tokyo'))`,
        [TYPE, today],
      )
    ).map((r) => r.d),
  );
  const day = nextTrafficDay(today, asked);
  if (!day) return { status: "fresh", message: "ビジネスレポートは読み込み済みです。" };
  let reportId: string;
  try {
    reportId = await api.createReport(TYPE, trafficReportOptions(day));
  } catch (e) {
    if (!(e instanceof SpApiError)) throw e;
    // ロールがないなど。記録して、きょうはもう頼まない
    await withActor(SYSTEM, (c) =>
      c.query(
        `INSERT INTO core.amazon_report_requests (report_type, report_id, status, requested_at, finished_at, error, data_date) VALUES ($1, 'none', 'failed', $2, $2, $3, $4)`,
        [TYPE, now, e.message.slice(0, 300), day],
      ),
    );
    return { status: "unavailable", day, message: `ビジネスレポートを頼めませんでした：${e.message}` };
  }
  await withActor(SYSTEM, (c) =>
    c.query(`INSERT INTO core.amazon_report_requests (report_type, report_id, status, requested_at, data_date) VALUES ($1, $2, 'pending', $3, $4)`, [TYPE, reportId, now, day]),
  );
  return { status: "requested", day, message: `ビジネスレポート（${day}）を頼みました。` };
}
