import "server-only";
import { reportChecks, reportScores, type ReportRow } from "@/lib/benchmark-calc";
import { normalizeSearch } from "@/lib/codes";
import { query } from "@/lib/db";
import type { Benchmark } from "@/lib/inspection-calc";
import { groupPartsWithSerials, type PagePart, type PartWithSerials } from "@/lib/product-page-calc";

// 検査成績書（仕様書 F13）。お客様の箱に入れる紙に載せるものだけを、ここで選んで返す。
//   ・検品した人・製品シリアル・OS のシリアル（プロダクトキーのことがある）・仕入れ・上限を超えて合格にした理由・メモは、返さない（SELECT にも書かない）

export type InspectionReport = { mgmtNo: string; name: string; inspectedAt: Date; checks: ReportRow[]; scores: ReportRow[]; parts: PartWithSerials[] };

/** 今の回で②に合格した個体の成績書。まだ合格していなければ null */
export async function getInspectionReport(rawMgmtNo: string): Promise<InspectionReport | null> {
  const [r] = await query<{
    unitId: number;
    mgmtNo: string;
    name: string;
    inspectedAt: Date;
    checklist: Record<string, boolean | "na">;
    stressTestMinutes: number | null;
    maxCpuTempC: number | null;
    maxGpuTempC: number | null;
    benchmarks: Benchmark[];
    runId: number | null;
  }>(
    `SELECT u.id AS "unitId", u.mgmt_no AS "mgmtNo", s.name, i.finished_at AS "inspectedAt", i.checklist, i.stress_test_minutes AS "stressTestMinutes",
            i.max_cpu_temp_c AS "maxCpuTempC", i.max_gpu_temp_c AS "maxGpuTempC", i.benchmarks, i.benchmark_run_id AS "runId"
       FROM core.units u
       JOIN core.skus s ON s.id = u.sku_id
       JOIN core.inspections i ON i.unit_id = u.id AND i.stage = 'software' AND i.result = 'pass' AND i.finished_at > coalesce(u.assembled_at, '-infinity')
      WHERE u.mgmt_no = $1 AND u.status <> 'assembling'
      ORDER BY i.finished_at DESC, i.id DESC LIMIT 1`,
    [normalizeSearch(rawMgmtNo)],
  );
  if (!r) return null;
  const [results, parts] = await Promise.all([
    query<{ metric: string; toolVersion: string | null; conditions: string | null }>(
      `SELECT metric, tool_version AS "toolVersion", conditions FROM core.benchmark_results WHERE run_id = $1 AND value IS NOT NULL`,
      [r.runId],
    ),
    // ログインなしの QR のページ（lib/product-page）には、シリアルを出さない。そちらの問い合わせとは分けておく
    query<Omit<PagePart, "qty"> & { serial: string | null }>(
      `SELECT pm.category, pm.maker, pm.name, pm.model_no AS "modelNo", CASE WHEN pm.category <> 'os' THEN p.serial_no END AS serial
         FROM core.unit_parts up
         JOIN core.units u ON u.id = up.unit_id
         JOIN core.part_items p ON p.id = up.part_item_id
         JOIN core.part_models pm ON pm.id = p.part_model_id
         LEFT JOIN core.sku_slots ss ON ss.sku_id = u.sku_id AND ss.slot = up.slot
        WHERE up.unit_id = $1 AND up.removed_at IS NULL
        ORDER BY ss.sort_order NULLS LAST, up.installed_at, up.id`,
      [r.unitId],
    ),
  ]);
  return { mgmtNo: r.mgmtNo, name: r.name, inspectedAt: r.inspectedAt, checks: reportChecks(r), scores: reportScores(r.benchmarks, results), parts: groupPartsWithSerials(parts) };
}
