// 出荷前の自動検査：コードの発行 → 鍵に替える → 結果を1回送る（窓口の route.ts を直接呼ぶ）
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as claim } from "@/app/api/bench/claim/route";
import { POST as result } from "@/app/api/bench/result/route";
import { tokenSha256 } from "@/lib/ai/gateway-calc";
import { startUnit } from "@/lib/assembly";
import { MAX_CODE_FAILURES, currentBenchmark, startBenchmark } from "@/lib/benchmark";
import { getPool, query } from "@/lib/db";
import { getInspection, getInspectionSettings, recordInspection } from "@/lib/inspection";
import { getInspectionReport } from "@/lib/inspection-report";

let sato: number;
let takahashi: number;
let unit: string;

const userId = async (email: string) => (await query<{ id: number }>("SELECT id FROM core.users WHERE email = $1", [email]))[0].id;
const post = (body: unknown, token?: string) =>
  new NextRequest("http://localhost/api/bench/x", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} });
const start = async () => {
  const r = await startBenchmark(takahashi, unit);
  if (!r.ok) throw new Error(r.message);
  return r.code;
};
const token = async () => ((await (await claim(post({ code: await start(), version: "1.0.0" }))).json()) as { token: string }).token;
const good = { parts: { cpu: "AMD Ryzen 7 9700X" }, results: [{ metric: "cpu_max_c", value: 81.5 }, { metric: "gpu_max_c", error: "読めません" }] };
const open = () => query<{ id: number }>(`SELECT b.id FROM core.benchmark_runs b WHERE b.finished_at IS NULL AND b.canceled_at IS NULL`);

beforeAll(async () => {
  sato = await userId("sato@zerobit.example");
  takahashi = await userId("takahashi@zerobit.example");
  const [sku] = await query<{ id: number }>("SELECT id FROM core.skus WHERE code = 'ZB-G5070-R7'");
  unit = await startUnit(sato, sku.id);
  await query(`UPDATE core.units SET status = 'inspecting', assembled_at = now() WHERE mgmt_no = $1`, [unit]);
});
afterAll(() => getPool().end());

describe("始める", () => {
  it("①に合格するまで始められない", async () => {
    expect(await startBenchmark(takahashi, unit)).toMatchObject({ ok: false, message: expect.stringContaining("②") });
    await query(
      `INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by)
       SELECT id, 'assembled', 'wiring', 'local:x.jpg', repeat('d', 64), 'image/jpeg', 1, $2 FROM core.units WHERE mgmt_no = $1`,
      [unit, takahashi],
    );
    await query(`INSERT INTO core.inspections (unit_id, inspector_id, stage, result) SELECT id, $2, 'assembled', 'pass' FROM core.units WHERE mgmt_no = $1`, [unit, takahashi]);
  });
  it("検品を任せていない人は始められない", async () => {
    expect(await startBenchmark(sato, unit)).toMatchObject({ ok: false });
  });
  it("コードはハッシュだけを残し、出し直すと前のコードは使えない", async () => {
    const first = await start();
    const second = await start();
    const rows = await query<{ code_sha256: string }>("SELECT code_sha256 FROM core.benchmark_runs");
    expect(JSON.stringify(rows)).not.toContain(first);
    expect((await claim(post({ code: first, version: "1.0.0" }))).status).toBe(401);
    expect(await open()).toHaveLength(1);
    const r = await claim(post({ code: second.toLowerCase(), version: "1.0.0" }));
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toEqual({ token: expect.stringMatching(/^zbb_/), mgmtNo: unit, name: expect.any(String) });
    expect((await claim(post({ code: second, version: "1.0.0" }))).status).toBe(401); // 2回目は使えない
  });
  it("期限が切れたコードは使えない", async () => {
    await query("UPDATE core.benchmark_runs SET canceled_at = now() WHERE finished_at IS NULL AND canceled_at IS NULL");
    await query(
      `INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, created_at, code_expires_at)
       SELECT id, $2, $3, now() - interval '16 minutes', now() - interval '1 minute' FROM core.units WHERE mgmt_no = $1`,
      [unit, takahashi, tokenSha256("ABCD2345")],
    );
    expect((await claim(post({ code: "ABCD2345", version: "1.0.0" }))).status).toBe(401);
  });
  it("形がおかしい本文は断る", async () => {
    expect((await claim(post("{"))).status).toBe(400);
    expect((await claim(post({ code: "x", version: "1.0.0" }))).status).toBe(400);
    expect((await claim(post("x".repeat(2000)))).status).toBe(413);
  });
});

describe("結果を送る", () => {
  it("鍵がないと送れない", async () => {
    expect((await result(post(good))).status).toBe(401);
    expect((await result(post(good, `zbb_${"a".repeat(43)}`))).status).toBe(401);
  });
  it("まちがった形は断り、直して送り直せる。2回目の同じ送信は何も変えない", async () => {
    const t = await token();
    expect((await result(post({ results: [] }, t))).status).toBe(400);
    const r = await result(post(good, t));
    expect(r.status).toBe(200);
    const body = await r.json();
    expect((await result(post({ ...good, results: [{ metric: "cpu_max_c", value: 50 }] }, t))).status).toBe(200);
    const rows = await query(
      `SELECT r.metric, r.value, r.error FROM core.benchmark_results r JOIN core.benchmark_runs b ON b.id = r.run_id ORDER BY r.id`,
    );
    expect(rows).toEqual([
      { metric: "cpu_max_c", value: 81.5, error: null },
      { metric: "gpu_max_c", value: null, error: "読めません" },
    ]);
    expect(await (await result(post(good, t))).json()).toEqual(body);
  });
  it("取り消した検査・組立に戻した個体の結果は受け取らない", async () => {
    const t = await token();
    await start();
    expect((await result(post(good, t))).status).toBe(409);
    const t2 = await token();
    await query("UPDATE core.units SET status = 'assembling' WHERE mgmt_no = $1", [unit]);
    expect((await result(post(good, t2))).status).toBe(409);
    await query("UPDATE core.units SET status = 'inspecting' WHERE mgmt_no = $1", [unit]);
  });
});

describe("②の記録に使う", () => {
  const latest = async () => (await currentBenchmark(unit))!;
  const fail = { result: "fail", note: "ファンの音", nextAction: "retry" };
  it("画面の状態：待ち → 検査中 → 完了", async () => {
    const code = await start();
    expect((await latest()).state).toBe("waiting");
    const { token: t } = (await (await claim(post({ code, version: "1.0.0" }))).json()) as { token: string };
    expect((await latest()).state).toBe("running");
    const results = [{ metric: "cpu_max_c", value: 95 }, { metric: "gpu_max_c", error: "読めません" }, { metric: "stress_minutes", value: 60 }, { metric: "cinebench_multi", value: 1200 }];
    await result(post({ parts: {}, results }, t));
    expect(await latest()).toMatchObject({ state: "finished", results: [{ metric: "cpu_max_c", value: 95 }, { error: "読めません" }, {}, {}] });
  });
  it("送られた値ではなく測った値で記録し、上限も測った値で見る", async () => {
    const run = await latest();
    const { checklist } = await getInspectionSettings();
    const pass = { result: "pass", checks: checklist.software.map((i) => (i.na ? "na" : "ok")), benchmarkRunId: String(run.id), stressTestMinutes: "999", maxCpuTempC: "50", maxGpuTempC: "70" };
    // 画面から 50℃ と送られても、95℃ なので理由が要る
    expect(await recordInspection(takahashi, unit, "software", pass)).toMatchObject({ ok: false, errors: [expect.stringContaining("CPU 95.0℃")] });
    expect(await recordInspection(takahashi, unit, "software", { ...fail, benchmarkRunId: String(run.id), maxCpuTempC: "50", maxGpuTempC: "70" })).toMatchObject({ ok: true });
    expect((await getInspection(unit))!.records[0]).toMatchObject({ auto: true, stressTestMinutes: 60, maxCpuTempC: 95, maxGpuTempC: 70, benchmarks: [{ name: "Cinebench マルチ", score: 1200 }] });
    // 一度使った結果は、直したあとの記録には使えない
    expect(await currentBenchmark(unit)).toBeNull();
    expect(await recordInspection(takahashi, unit, "software", { ...fail, benchmarkRunId: String(run.id) })).toMatchObject({ ok: false, message: expect.stringContaining("使えません") });
  });
  it("自動の結果を使わずに記録すると、出したままのコードは使えなくなる", async () => {
    const code = await start();
    expect(await recordInspection(takahashi, unit, "software", { ...fail, benchmarkRunId: "" })).toMatchObject({ ok: true });
    expect((await getInspection(unit))!.records[0].auto).toBe(false);
    expect((await claim(post({ code, version: "1.0.0" }))).status).toBe(401);
  });
  it("終わっていない検査や、おかしな番号は使えない", async () => {
    await token();
    for (const id of [String((await latest()).id), "x", "0"]) {
      expect(await recordInspection(takahashi, unit, "software", { ...fail, benchmarkRunId: id })).toMatchObject({ ok: false });
    }
  });
});

it("検査成績書は②に合格してから。検品した人・メモ・上限超えの理由は載らない。組立に戻したら刷れない", async () => {
  expect(await getInspectionReport(unit)).toBeNull();
  await result(post({ parts: {}, results: [{ metric: "cpu_max_c", value: 95 }, { metric: "ssd_seq_read", value: 7000, toolVersion: "DiskSpd 2.2", conditions: "1MiB" }, { metric: "stress_minutes", value: 60 }] }, await token()));
  const { checklist } = await getInspectionSettings();
  const r = await recordInspection(takahashi, unit, "software", {
    result: "pass",
    checks: checklist.software.map((i) => (i.na ? "na" : "ok")),
    benchmarkRunId: String((await currentBenchmark(unit))!.id),
    warningReason: "ひみつの理由",
    note: "ひみつのメモ",
  });
  expect(r).toMatchObject({ ok: true });
  for (const [slot, model, serial] of [["CPU", "100-100001404WOF", "REP-CPU-1"], ["OS", "WIN11-HOME", "REP-OS-KEY"]]) {
    await query(
      `WITH p AS (INSERT INTO core.part_items (part_model_id, serial_no, cost_excl_tax) SELECT id, $3, 1000 FROM core.part_models WHERE model_no = $2 RETURNING id)
       INSERT INTO core.unit_parts (unit_id, slot, part_item_id, installed_by) SELECT u.id, $1, p.id, $4 FROM core.units u, p WHERE u.mgmt_no = $5`,
      [slot, model, serial, sato, unit],
    );
  }
  const report = await getInspectionReport(unit.toLowerCase());
  expect(report!.parts).toMatchObject([{ category: "cpu", serials: ["REP-CPU-1"] }, { category: "os", serials: [] }]);
  expect(JSON.stringify(report)).not.toContain("REP-OS-KEY");
  expect(report).toMatchObject({
    mgmtNo: unit,
    checks: [{ label: "メモリテスト" }, { label: "SSD の健康状態" }, { value: "60分 完了" }, { value: "95.0 ℃" }],
    scores: [{ label: "SSD 連続読み込み", value: "7,000 MB/s", note: "DiskSpd 2.2・1MiB" }],
  });
  expect(JSON.stringify(report)).not.toMatch(/ひみつ|高橋|上限/);
  await query("UPDATE core.units SET status = 'assembling' WHERE mgmt_no = $1", [unit]);
  expect(await getInspectionReport(unit)).toBeNull();
});

describe("検査成績書の CPU の基準", () => {
  /** ②に合格した個体を1台作る（DB の決まりを通して入れる） */
  let seq = 0;
  const inspected = async (multi: number, { cpu = "TEST CPU 9700X", version = "Cinebench 2026", result = "pass" } = {}) => {
    const no = `ZB-2612-${String(8000 + ++seq)}`;
    const h = (p: string) => tokenSha256(`${p}${seq}`);
    const [{ id }] = await query<{ id: number }>(
      `INSERT INTO core.units (mgmt_no, sku_id, status, assembled_by, assembled_at) SELECT $1, min(id), 'inspecting', $2, now() - interval '1 day' FROM core.skus RETURNING id`,
      [no, sato],
    );
    await query(`INSERT INTO core.inspection_photos (unit_id, stage, kind, storage_uri, sha256, mime_type, size_bytes, taken_by) VALUES ($1, 'assembled', 'wiring', 'local:x.jpg', $2, 'image/jpeg', 1, $3)`, [id, h("photo"), takahashi]);
    await query(`INSERT INTO core.inspections (unit_id, inspector_id, stage, result) VALUES ($1, $2, 'assembled', 'pass')`, [id, takahashi]);
    const [run] = await query<{ id: number }>(
      `INSERT INTO core.benchmark_runs (unit_id, started_by, code_sha256, code_expires_at, token_sha256, token_expires_at, claimed_at, app_version)
       VALUES ($1, $2, $3, now() + interval '15 min', $4, now() + interval '1 hour', now(), '1.0.0') RETURNING id`,
      [id, takahashi, h("code"), h("token")],
    );
    await query(`INSERT INTO core.benchmark_results (run_id, metric, value, tool_version) VALUES ($1, 'cinebench_multi', $2, $3)`, [run.id, multi, version]);
    await query(`UPDATE core.benchmark_runs SET finished_at = clock_timestamp(), parts = jsonb_build_object('cpu', $2::text) WHERE id = $1`, [run.id, cpu]);
    await query(
      `INSERT INTO core.inspections (unit_id, inspector_id, stage, result, stress_test_minutes, max_cpu_temp_c, benchmarks, benchmark_run_id, note, next_action)
       VALUES ($1, $2, 'software', $3, 60, 70, jsonb_build_array(jsonb_build_object('name', 'Cinebench マルチ', 'score', $4::numeric)), $5, CASE WHEN $3 = 'fail' THEN 'x' END, CASE WHEN $3 = 'fail' THEN 'retry' END)`,
      [id, takahashi, result, multi, run.id],
    );
    return no;
  };
  it("同じ CPU・同じ版で合格した、前の5台から中央値を出す。自分とあとの個体は入れない", async () => {
    await inspected(9999, { cpu: "TEST CPU 9600X" });
    await inspected(9999, { version: "Cinebench 2024" });
    await inspected(9999, { result: "fail" });
    for (const v of [4000, 4600, 4700]) await inspected(v);
    const fourth = await inspected(4800);
    await inspected(5000);
    expect((await getInspectionReport(fourth))!.baselineUnits).toBeNull(); // 前に3台だけ
    const sixth = await inspected(4100);
    const report = await getInspectionReport(sixth);
    expect(report).toMatchObject({ baselineUnits: 5, scores: [{ value: "4,100 点", baseline: "4,700 点" }] });
    await inspected(1);
    expect(await getInspectionReport(sixth)).toEqual(report); // 刷り直しても同じ
  });
});

it("コードのまちがいが続いたら、正しいかを見ずに止める", async () => {
  await query("INSERT INTO core.benchmark_code_failures (at) SELECT now() FROM generate_series(1, $1::int)", [MAX_CODE_FAILURES]);
  expect((await claim(post({ code: "ABCD2345", version: "1.0.0" }))).status).toBe(429);
});
