import "server-only";
import { MIN_BASELINE_UNITS, reportChecks, reportScores, type Baseline, type ReportRow } from "@/lib/benchmark-calc";
import { normalizeSearch } from "@/lib/codes";
import { query } from "@/lib/db";
import type { Benchmark } from "@/lib/inspection-calc";
import { groupPartsWithSerials, type PagePart, type PartWithSerials } from "@/lib/product-page-calc";

// 検査成績書（仕様書 F13）。お客様の箱に入れる紙に載せるものだけを、ここで選んで返す。
//   ・検品した人・製品シリアル・OS のシリアル（プロダクトキーのことがある）・仕入れ・上限を超えて合格にした理由・メモは、返さない（SELECT にも書かない）

export type InspectionReport = { mgmtNo: string; name: string; inspectedAt: Date; checks: ReportRow[]; scores: ReportRow[]; parts: PartWithSerials[]; /** 基準に使った台数。基準を出さないときは null */ baselineUnits: number | null };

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
  const [results, parts, baselines] = await Promise.all([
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
    cpuBaselines(r.runId),
  ]);
  const usable = baselines.filter((b) => b.units >= MIN_BASELINE_UNITS);
  return { mgmtNo: r.mgmtNo, name: r.name, inspectedAt: r.inspectedAt, checks: reportChecks(r), scores: reportScores(r.benchmarks, results, usable), parts: groupPartsWithSerials(parts), baselineUnits: usable.length > 0 ? Math.min(...usable.map((b) => b.units)) : null };
}

/**
 * CPU の点数の基準：同じ CPU（PC から読んだ名前）を、同じ版の Cinebench で測った、ほかの個体の中央値。
 * ②に合格した記録に使った結果だけを、1台に1つ（いちばん新しいもの）数える。この検査より後の結果は入れない（刷り直しても同じ数字になるように）
 */
async function cpuBaselines(runId: number | null): Promise<Baseline[]> {
  if (runId === null) return [];
  return query<Baseline>(
    `SELECT metric, round(percentile_cont(0.5) WITHIN GROUP (ORDER BY value)::numeric) AS median, count(*)::int AS units
       FROM (SELECT DISTINCT ON (o.unit_id, x.metric) x.metric, x.value
               FROM core.benchmark_runs me
               JOIN core.benchmark_results mine ON mine.run_id = me.id AND mine.metric IN ('cinebench_multi', 'cinebench_single') AND mine.value IS NOT NULL
               JOIN core.benchmark_runs o ON o.unit_id <> me.unit_id AND o.finished_at < me.finished_at AND o.parts ->> 'cpu' = me.parts ->> 'cpu'
               JOIN core.inspections i ON i.benchmark_run_id = o.id AND i.result = 'pass'
               JOIN core.benchmark_results x ON x.run_id = o.id AND x.metric = mine.metric AND x.value IS NOT NULL
                AND x.tool_version IS NOT DISTINCT FROM mine.tool_version
              WHERE me.id = $1
              ORDER BY o.unit_id, x.metric, o.finished_at DESC) latest
      GROUP BY metric`,
    [runId],
  );
}
