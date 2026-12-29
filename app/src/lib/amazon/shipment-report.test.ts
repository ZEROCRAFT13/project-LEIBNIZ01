// FBA の発送日の取り込み（テスト用 DB。SP-API はまねる。注文番号・SKU は作ったダミー）
import { afterAll, describe, expect, it } from "vitest";
import { stepShipmentImport } from "@/lib/amazon/shipment-report";
import { SpApiError, type ReportsApi } from "@/lib/amazon/sp-api";
import { getPool, query } from "@/lib/db";

let status = "DONE";
let report = "";
let refuse = false;
const asked: string[] = [];
const api: ReportsApi = {
  async createReport(type, opts) {
    if (refuse) throw new SpApiError("Amazon への送信に失敗しました（403）。", 403, "Unauthorized");
    asked.push(`${type} ${opts?.dataStartTime}`);
    return `S${asked.length}`;
  },
  async getReport() {
    return { status, documentId: status === "DONE" ? "DOC1" : null };
  },
  async downloadReport() {
    return new TextEncoder().encode(report);
  },
};
const file = (...rows: string[]) => ["shipment-date\tsku\tquantity\tamazon-order-id\tship-city\tship-postal-code", ...rows].join("\n");
const saved = () => query(`SELECT order_no, seller_sku, shipped_at, qty FROM core.fba_customer_shipments WHERE seller_sku = 'ZB-T-FBA' ORDER BY shipped_at`);
const openTasks = async () => (await query(`SELECT 1 FROM core.tasks WHERE source_ref = 'amazon-fba-shipments' AND status NOT IN ('done', 'cancelled')`)).length;
const A = "503-0000000-0000901\tダミー市\t000-0000";
const B = "503-0000000-0000902\tダミー市\t000-0000";

afterAll(async () => {
  await getPool().end();
});

describe("FBA の発送日の取り込み", () => {
  it("今月を頼む → 待つ → できたら入れる。次は前の月。同じ発送は増えない", async () => {
    status = "IN_PROGRESS";
    expect(await stepShipmentImport(api, new Date("2026-12-28T00:00:00Z"))).toMatchObject({ status: "requested", month: "2026-12-01" });
    expect(asked).toEqual(["GET_FBA_FULFILLMENT_CUSTOMER_SHIPMENT_SALES_DATA 2026-12-01T00:00:00+09:00"]);
    expect(await stepShipmentImport(api, new Date("2026-12-28T01:00:00Z"))).toMatchObject({ status: "waiting" });
    status = "DONE";
    report = file(`2026-12-20T23:30:00+09:00\tZB-T-FBA\t1\t${A}`);
    expect(await stepShipmentImport(api, new Date("2026-12-28T02:00:00Z"))).toMatchObject({ status: "imported", rows: 1 });

    // 出荷のない月は Amazon がレポートを取り消す。失敗にしない
    expect(await stepShipmentImport(api, new Date("2026-12-28T03:00:00Z"))).toMatchObject({ status: "requested", month: "2026-11-01" });
    status = "CANCELLED";
    expect(await stepShipmentImport(api, new Date("2026-12-28T04:00:00Z"))).toMatchObject({ status: "imported", rows: 0 });
    expect(await openTasks()).toBe(0);

    // 6時間たったので、今月を取り直す
    status = "DONE";
    expect(await stepShipmentImport(api, new Date("2026-12-28T07:00:00Z"))).toMatchObject({ status: "requested", month: "2026-12-01" });
    report = file(`2026-12-20T23:30:00+09:00\tZB-T-FBA\t1\t${A}`, `2026-12-28T09:00:00+09:00\tZB-T-FBA\t2\t${B}`);
    await stepShipmentImport(api, new Date("2026-12-28T08:00:00Z"));
    expect(await saved()).toEqual([
      { order_no: "503-0000000-0000901", seller_sku: "ZB-T-FBA", shipped_at: new Date("2026-12-20T14:30:00Z"), qty: 1 },
      { order_no: "503-0000000-0000902", seller_sku: "ZB-T-FBA", shipped_at: new Date("2026-12-28T00:00:00Z"), qty: 2 },
    ]);
  });

  it("頼めない・読めないときは ToDo を1つ出し、次に取れたら閉じる", async () => {
    refuse = true;
    expect(await stepShipmentImport(api, new Date("2026-12-29T00:00:00Z"))).toMatchObject({ status: "failed", month: "2026-12-01" });
    refuse = false;
    expect(await stepShipmentImport(api, new Date("2026-12-29T01:00:00Z"))).toMatchObject({ status: "requested", month: "2026-10-01" });
    report = "形の変わった見出し\n1";
    expect(await stepShipmentImport(api, new Date("2026-12-29T02:00:00Z"))).toMatchObject({ status: "failed" });
    expect(await openTasks()).toBe(1);

    expect(await stepShipmentImport(api, new Date("2026-12-30T01:00:00Z"))).toMatchObject({ status: "requested", month: "2026-12-01" });
    report = file(`2026-12-28T09:00:00+09:00\tZB-T-FBA\t2\t${B}`, "壊れた行");
    expect(await stepShipmentImport(api, new Date("2026-12-30T02:00:00Z"))).toMatchObject({ status: "imported", rows: 1 });
    expect(await openTasks()).toBe(0);
    const [last] = await query<{ error: string }>(`SELECT error FROM core.amazon_report_requests WHERE report_id = $1`, [`S${asked.length}`]);
    expect(last.error).toBe("1行を読めませんでした");
    expect(await saved()).toHaveLength(2);
  });
});
