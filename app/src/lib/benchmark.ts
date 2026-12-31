import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import { tokenSha256 } from "@/lib/ai/gateway-calc";
import { CODE_MINUTES, TOKEN_HOURS, comparePartWarnings, type BenchReport, type Metric, type RegisteredPart } from "@/lib/benchmark-calc";
import { normalizeSearch } from "@/lib/codes";
import { query, withActor } from "@/lib/db";
import { Refused, dbMessage, lockForInspection } from "@/lib/inspection";

// 出荷前の自動検査（仕様書 F6）。検品する人がコードを出し、検査アプリ（bench/）がコードを鍵に替えて、結果を1回だけ送る。
//   ・コード（15分）も鍵（12時間）も、DB にはハッシュだけを残す
//   ・鍵でできるのは、その検査の結果を送ることだけ。ほかの個体や画面は見られない

const LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 製品シリアルと同じ、紛らわしくない32文字
const newCode = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join("");

/** 10分にこれだけ間違えられたら、しばらくコードを受け付けない（総当たりを止める） */
export const MAX_CODE_FAILURES = 300;

export type StartResult = { ok: true; code: string } | { ok: false; message: string };

/** 「自動検査を始める」。前の、終わっていない検査は取り消す（そのコードと鍵は使えなくなる） */
export async function startBenchmark(inspectorId: number, rawMgmtNo: string): Promise<StartResult> {
  const mgmtNo = normalizeSearch(rawMgmtNo);
  try {
    return await withActor({ kind: "user", userId: inspectorId }, async (c) => {
      const { unit, stage } = await lockForInspection(c, mgmtNo, inspectorId);
      if (stage !== "software") throw new Refused("自動検査は、② Windows とベンチマーク の段階で始めてください。");
      await c.query(`UPDATE core.benchmark_runs SET canceled_at = now() WHERE unit_id = $1 AND finished_at IS NULL AND canceled_at IS NULL`, [unit.id]);
      const code = newCode();
      await c.query(
        `INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at) VALUES ($1, $2, $3, now() + make_interval(mins => $4))`,
        [unit.id, inspectorId, tokenSha256(code), CODE_MINUTES],
      );
      return { ok: true, code };
    });
  } catch (error) {
    if (error instanceof Refused) return { ok: false, message: error.message };
    const m = dbMessage(error);
    if (m) return { ok: false, message: m };
    throw error;
  }
}

export type ClaimResult = { status: "ok"; token: string; mgmtNo: string; name: string } | { status: "invalid" } | { status: "busy" };

/** コードを鍵に替える（1回だけ）。まちがい・期限切れ・使用済みは区別しない */
export async function claimBenchmark(code: string, appVersion: string): Promise<ClaimResult> {
  return withActor({ kind: "system" }, async (c) => {
    await c.query(`DELETE FROM core.benchmark_code_failures WHERE at < now() - interval '1 day'`);
    const failures = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.benchmark_code_failures WHERE at > now() - interval '10 minutes'`);
    if (failures.rows[0].n >= MAX_CODE_FAILURES) return { status: "busy" };
    const token = `zbb_${randomBytes(32).toString("base64url")}`;
    const r = await c.query<{ mgmtNo: string; name: string }>(
      `UPDATE core.benchmark_runs b
          SET token_sha256 = $2, token_expires_at = now() + make_interval(hours => $3), claimed_at = now(), app_version = $4
         FROM core.units u JOIN core.skus s ON s.id = u.sku_id
        WHERE u.id = b.unit_id AND b.code_sha256 = $1 AND b.code_expires_at > now() AND b.claimed_at IS NULL AND b.canceled_at IS NULL
          AND u.status = 'inspecting'
        RETURNING u.mgmt_no AS "mgmtNo", s.name`,
      [tokenSha256(code), tokenSha256(token), TOKEN_HOURS, appVersion],
    );
    if (!r.rows[0]) {
      await c.query(`INSERT INTO core.benchmark_code_failures DEFAULT VALUES`);
      return { status: "invalid" };
    }
    return { status: "ok", token, ...r.rows[0] };
  });
}

/** 鍵が今使えるか（結果の本文を読む前に見る）。送り直しのため、終わった検査の鍵も期限までは通す */
export async function benchTokenKnown(token: string): Promise<boolean> {
  const rows = await query(`SELECT 1 FROM core.benchmark_runs WHERE token_sha256 = $1 AND token_expires_at > now()`, [tokenSha256(token)]);
  return rows.length > 0;
}

export type SubmitResult = { status: "ok"; partWarnings: string[] } | { status: "closed" };

/** 結果を受け取って、検査を終える。同じ結果が送り直されたら、何も変えずに同じ答えを返す */
export async function submitBenchmark(token: string, report: BenchReport): Promise<SubmitResult> {
  return withActor({ kind: "system" }, async (c) => {
    const [run] = (
      await c.query<{ id: number; unit_id: number; finished: boolean; canceled: boolean; warnings: string[]; current: boolean }>(
        `SELECT b.id, b.unit_id, b.finished_at IS NOT NULL AS finished, b.canceled_at IS NOT NULL AS canceled, b.part_warnings AS warnings,
                u.status = 'inspecting' AND b.created_at > coalesce(u.assembled_at, '-infinity') AS current
           FROM core.benchmark_runs b JOIN core.units u ON u.id = b.unit_id
          WHERE b.token_sha256 = $1 AND b.token_expires_at > now()
          FOR UPDATE OF b`,
        [tokenSha256(token)],
      )
    ).rows;
    if (run?.finished) return { status: "ok", partWarnings: run.warnings };
    if (!run || run.canceled || !run.current) return { status: "closed" };

    const registered = await c.query<RegisteredPart>(
      `SELECT pm.category, pm.maker, pm.name, pm.model_no AS "modelNo", p.serial_no AS serial
         FROM core.unit_parts up
         JOIN core.part_items p ON p.id = up.part_item_id
         JOIN core.part_models pm ON pm.id = p.part_model_id
        WHERE up.unit_id = $1 AND up.removed_at IS NULL
        ORDER BY up.id`,
      [run.unit_id],
    );
    const partWarnings = comparePartWarnings(registered.rows, report.parts);
    for (const r of report.results) {
      await c.query(
        `INSERT INTO core.benchmark_results (run_id, metric, value, error, tool_version, conditions) VALUES ($1, $2, $3, $4, $5, $6)`,
        [run.id, r.metric, r.value, r.error, r.toolVersion, r.conditions],
      );
    }
    await c.query(`UPDATE core.benchmark_runs SET finished_at = now(), parts = $2, part_warnings = $3 WHERE id = $1`, [
      run.id,
      JSON.stringify(report.parts),
      partWarnings,
    ]);
    return { status: "ok", partWarnings };
  });
}

export type BenchmarkView = {
  id: number;
  /** waiting: コードを入れるのを待っている ／ running: PC で検査中 ／ expired: 時間切れ ／ finished: 結果が届いた */
  state: "waiting" | "running" | "expired" | "finished";
  finishedAt: Date | null;
  partWarnings: string[];
  results: { metric: Metric; value: number | null; error: string | null; conditions: string | null }[];
};

/** ②の画面に出す自動検査。今の回の、いちばん新しいもの（取り消したもの・そのあとに②を記録したものは出さない） */
export async function currentBenchmark(rawMgmtNo: string): Promise<BenchmarkView | null> {
  const [run] = await query<Omit<BenchmarkView, "results">>(
    `SELECT b.id, b.finished_at AS "finishedAt", b.part_warnings AS "partWarnings",
            CASE WHEN b.finished_at IS NOT NULL THEN 'finished'
                 WHEN coalesce(b.token_expires_at, b.code_expires_at) <= now() THEN 'expired'
                 WHEN b.claimed_at IS NOT NULL THEN 'running' ELSE 'waiting' END AS state
       FROM core.benchmark_runs b JOIN core.units u ON u.id = b.unit_id
      WHERE u.mgmt_no = $1 AND b.canceled_at IS NULL AND b.created_at > coalesce(u.assembled_at, '-infinity')
        AND NOT EXISTS (SELECT 1 FROM core.inspections i WHERE i.unit_id = b.unit_id AND i.stage = 'software' AND i.finished_at > b.created_at)
      ORDER BY b.created_at DESC, b.id DESC LIMIT 1`,
    [normalizeSearch(rawMgmtNo)],
  );
  if (!run) return null;
  const results = await query<BenchmarkView["results"][number]>(
    `SELECT metric, value, error, conditions FROM core.benchmark_results WHERE run_id = $1 ORDER BY id`,
    [run.id],
  );
  return { ...run, results };
}
