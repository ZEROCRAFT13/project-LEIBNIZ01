import { normalizeCode } from "@/lib/codes";
import type { Benchmark, InspectionRaw } from "@/lib/inspection-calc";

// 出荷前の自動検査（仕様書 F6）の、項目の一覧・コードの扱い・送られてきた結果の確かめ・部品の比べ方。DB は使わない。
// 検査アプリ（bench/）が送る形は、ここで決める。決めていない項目や、おかしな値は受け取らない。

export const CODE_MINUTES = 15;
export const TOKEN_HOURS = 12;

/** 測る項目。max は、読みまちがいを止めるための上限（合否の上限ではない） */
export const METRICS = {
  cpu_max_c: { label: "CPU 最高温度", unit: "℃", max: 150, decimals: 1 },
  gpu_max_c: { label: "GPU 最高温度", unit: "℃", max: 150, decimals: 1 },
  stress_minutes: { label: "負荷試験の時間", unit: "分", max: 1440, decimals: 0 },
  ssd_seq_read: { label: "SSD 連続読み込み", unit: "MB/s", max: 100_000, decimals: 0 },
  ssd_seq_write: { label: "SSD 連続書き込み", unit: "MB/s", max: 100_000, decimals: 0 },
  ssd_rnd_read: { label: "SSD ランダム読み込み（4K）", unit: "MB/s", max: 100_000, decimals: 0 },
  ssd_rnd_write: { label: "SSD ランダム書き込み（4K）", unit: "MB/s", max: 100_000, decimals: 0 },
  cinebench_multi: { label: "Cinebench マルチ", unit: "点", max: 1_000_000, decimals: 0 },
  cinebench_single: { label: "Cinebench シングル", unit: "点", max: 1_000_000, decimals: 0 },
} as const;
export type Metric = keyof typeof METRICS;
export const METRIC_KEYS = Object.keys(METRICS) as Metric[];
/** 点数・速度（温度と時間以外）。検品の「ベンチマーク」に入れる */
export const SCORE_METRICS = METRIC_KEYS.filter((m) => !["cpu_max_c", "gpu_max_c", "stress_minutes"].includes(m));

/** 小数のけたをそろえる（計算はここだけ。画面と印刷は同じ値を出す） */
export function roundMetric(metric: Metric, value: number): number {
  const p = 10 ** METRICS[metric].decimals;
  return Math.round(value * p) / p;
}

export function metricText(metric: Metric, value: number): string {
  const { unit, decimals } = METRICS[metric];
  return `${value.toLocaleString("ja-JP", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} ${unit}`;
}

// ---------------------------------------------------------------------
// 一度きりのコード（8文字。製品シリアルと同じ、紛らわしくない32文字）
// ---------------------------------------------------------------------

export function formatBenchCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function parseBenchCode(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 40) return null;
  const s = normalizeCode(raw).replace(/[-\s]/g, "");
  return /^[2-9A-HJ-NP-Z]{8}$/.test(s) ? s : null;
}

/** 検査アプリの鍵（Authorization: Bearer zbb_…）を取り出す */
export function benchToken(header: string | null): string | null {
  return /^Bearer (zbb_[A-Za-z0-9_-]{43})$/.exec(header ?? "")?.[1] ?? null;
}

/** 検査アプリの版（例：1.0.0） */
export function parseAppVersion(raw: unknown): string | null {
  return typeof raw === "string" && /^[0-9A-Za-z.+-]{1,40}$/.test(raw) ? raw : null;
}

// ---------------------------------------------------------------------
// 送られてきた結果
// ---------------------------------------------------------------------

/** PC から読んだ部品 */
export type BenchParts = { cpu: string | null; gpus: string[]; disks: { model: string; serial: string }[] };
export type BenchResult = { metric: Metric; value: number | null; error: string | null; toolVersion: string | null; conditions: string | null };
export type BenchReport = { parts: BenchParts; results: BenchResult[] };

/** 制御文字を除き、前後の空白を取る。長すぎる・文字でないなら null */
function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\p{Cc}/gu, " ").trim();
  return s.length > 0 && s.length <= max ? s : null;
}

export function parseBenchReport(body: unknown): { ok: true; value: BenchReport } | { ok: false; error: string } {
  const bad = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== "object") return bad("形がちがいます");
  const b = body as { parts?: unknown; results?: unknown };
  const p = (b.parts && typeof b.parts === "object" ? b.parts : {}) as { cpu?: unknown; gpus?: unknown; disks?: unknown };
  const list = (v: unknown) => (Array.isArray(v) ? v.slice(0, 8) : []);
  const parts: BenchParts = {
    cpu: str(p.cpu, 120),
    gpus: list(p.gpus).map((g) => str(g, 120)).filter((g) => g !== null),
    disks: list(p.disks).flatMap((d) => {
      const o = (d && typeof d === "object" ? d : {}) as { model?: unknown; serial?: unknown };
      const serial = str(o.serial, 80);
      return serial ? [{ model: str(o.model, 120) ?? "", serial }] : [];
    }),
  };

  if (!Array.isArray(b.results) || b.results.length === 0 || b.results.length > METRIC_KEYS.length) return bad("results がありません");
  const results: BenchResult[] = [];
  for (const raw of b.results) {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const metric = METRIC_KEYS.find((m) => m === r.metric);
    if (!metric) return bad("知らない項目があります");
    if (results.some((x) => x.metric === metric)) return bad(`${metric} が2つあります`);
    const error = str(r.error, 200);
    const value = r.value ?? null;
    if ((value === null) === (error === null)) return bad(`${metric} は、値か理由のどちらか一方を送ってください`);
    if (value !== null && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > METRICS[metric].max)) {
      return bad(`${metric} の値がおかしいです`);
    }
    // 0 は測れていない印（センサーが読めないときに 0 を返すものがある）
    if (value === 0) return bad(`${metric} が 0 です。測れなかったときは理由を送ってください`);
    results.push({
      metric,
      value: value === null ? null : roundMetric(metric, value as number),
      error,
      toolVersion: str(r.toolVersion, 60),
      conditions: str(r.conditions, 200),
    });
  }
  return { ok: true, value: { parts, results } };
}

// ---------------------------------------------------------------------
// 組立で登録した部品と比べる（ちがえば知らせるだけ。検査は止めない）
// ---------------------------------------------------------------------

export type RegisteredPart = { category: string; maker: string; name: string; modelNo: string; serial: string | null };

const squash = (s: string) => s.normalize("NFKC").toUpperCase().replace(/[^0-9A-Z]/g, "");

/** 「AMD Ryzen 7 9700X 8-Core Processor」→ 9700X、「Core Ultra 7 265K」→ 265K。読めなければ null */
export function cpuModel(name: string): string | null {
  const s = name.normalize("NFKC").toUpperCase();
  return (
    /RYZEN\s+(?:AI\s+)?(?:THREADRIPPER\s+)?(?:PRO\s+)?(?:\d\s+)?(?:PRO\s+)?(\d{4}[A-Z0-9]{0,3})\b/.exec(s)?.[1] ??
    /CORE.*?ULTRA\s+\d\s+(?:PROCESSOR\s+)?(\d{3}[A-Z]{0,2})\b/.exec(s)?.[1] ??
    /\bI\d[-\s](\d{4,5}[A-Z]{0,2})\b/.exec(s)?.[1] ??
    null
  );
}

/** 「NVIDIA GeForce RTX 5070 Ti」→ RTX5070TI。読めなければ null（内蔵の GPU など） */
export function gpuModel(name: string): string | null {
  const m = /\b(RTX|GTX|RX|ARC)\s*([AB]?\d{3,4})\s*(TI\s*SUPER|TI|SUPER|XTX|XT|GRE)?(?![A-Z])/.exec(name.normalize("NFKC").toUpperCase().replace(/\((TM|R|C)\)/g, ""));
  return m ? `${m[1]}${m[2]}${(m[3] ?? "").replace(/\s/g, "")}` : null;
}

export function comparePartWarnings(registered: RegisteredPart[], found: BenchParts): string[] {
  const out: string[] = [];
  const of = (category: string) => registered.filter((r) => r.category === category);
  const text = (r: RegisteredPart) => `${r.name} ${r.modelNo}`;

  const [r] = of("cpu");
  if (r) {
    const want = cpuModel(r.name) ?? cpuModel(text(r));
    const got = found.cpu ? cpuModel(found.cpu) : null;
    if (!found.cpu) out.push("CPU の型番を PC から読めませんでした");
    else if (want && got ? want !== got : want ? !squash(found.cpu).includes(want) : false) out.push(`CPU がちがいます（登録 ${r.name}／PC ${found.cpu}）`);
  }

  const gpus = found.gpus.map(gpuModel);
  for (const r of of("gpu")) {
    const want = gpuModel(r.name) ?? gpuModel(text(r));
    if (!want) continue;
    const i = gpus.indexOf(want);
    if (i >= 0) gpus.splice(i, 1);
    else out.push(`GPU がちがうか、読めません（登録 ${r.name}／PC ${found.gpus.join("、") || "なし"}）`);
  }

  const disks = found.disks.map((d) => squash(d.serial));
  for (const r of of("ssd")) {
    const want = squash(r.serial ?? "");
    if (want.length < 6) continue; // シリアルを登録していない部品は比べない
    if (!disks.some((d) => d.length >= 6 && (d.includes(want) || want.includes(d)))) out.push(`SSD のシリアルが合うものがありません（登録 ${r.name}）`);
  }
  return out;
}

// ---------------------------------------------------------------------
// 検品の記録に入れる
// ---------------------------------------------------------------------

export type MetricValue = { metric: Metric; value: number | null };

/** 自動で測れた項目は、画面から送られた値を使わず、測った値に置きかえる。測れなかった項目は、人が入れた値のまま */
export function mergeAutoResults(raw: InspectionRaw, results: MetricValue[]): InspectionRaw {
  const value = (m: Metric) => results.find((r) => r.metric === m)?.value ?? null;
  const over = (m: Metric, typed: string | undefined) => (value(m) === null ? typed : String(value(m)));
  const scores = SCORE_METRICS.flatMap((m) => (value(m) === null ? [] : [{ name: METRICS[m].label, score: String(value(m)) }]));
  return {
    ...raw,
    stressTestMinutes: over("stress_minutes", raw.stressTestMinutes),
    maxCpuTempC: over("cpu_max_c", raw.maxCpuTempC),
    maxGpuTempC: over("gpu_max_c", raw.maxGpuTempC),
    benchNames: [...scores.map((s) => s.name), ...(raw.benchNames ?? [])],
    benchScores: [...scores.map((s) => s.score), ...(raw.benchScores ?? [])],
  };
}

// ---------------------------------------------------------------------
// 検査成績書（お客様に渡す紙。仕様書 F13）
// ---------------------------------------------------------------------

export type ReportRow = { label: string; value: string; note: string | null; baseline?: string };

/** 同じ CPU を自動検査で測った、ほかの個体の中央値と台数 */
export type Baseline = { metric: string; median: number; units: number };
/** 基準に使うのは、これだけの台数がたまってから（少ないと、1台のぶれで基準が動く） */
export const MIN_BASELINE_UNITS = 5;

/** 「メモリテストでエラーなし」のような項目に OK を付けたか（項目の言葉は設定で変わるので、含む文字で探す） */
const okItem = (checklist: Record<string, boolean | "na">, word: string) => Object.entries(checklist).some(([k, v]) => v === true && k.includes(word));

/** 検査の結果の行。確かめていない・測っていないものは、行ごと出さない */
export function reportChecks(r: {
  checklist: Record<string, boolean | "na">;
  stressTestMinutes: number | null;
  maxCpuTempC: number | null;
  maxGpuTempC: number | null;
}): ReportRow[] {
  const rows: ReportRow[] = [];
  if (okItem(r.checklist, "メモリテスト")) rows.push({ label: "メモリテスト", value: "エラーなし", note: null });
  if (okItem(r.checklist, "SSD の健康状態")) rows.push({ label: "SSD の健康状態", value: "正常", note: null });
  if (r.stressTestMinutes !== null) rows.push({ label: "負荷試験", value: `${r.stressTestMinutes}分 完了`, note: null });
  if (r.maxCpuTempC !== null) rows.push({ label: "検査中の CPU 最高温度", value: metricText("cpu_max_c", r.maxCpuTempC), note: null });
  if (r.maxGpuTempC !== null) rows.push({ label: "検査中の GPU 最高温度", value: metricText("gpu_max_c", r.maxGpuTempC), note: null });
  return rows;
}

/** 点数・速度の行。自動で測った項目には、単位と測った条件、台数がたまっていれば基準を付ける */
export function reportScores(benchmarks: Benchmark[], results: { metric: string; toolVersion: string | null; conditions: string | null }[], baselines: Baseline[] = []): ReportRow[] {
  return benchmarks.map(({ name, score }) => {
    const auto = results.find((r) => METRICS[r.metric as Metric]?.label === name);
    const base = baselines.find((b) => b.metric === auto?.metric && b.units >= MIN_BASELINE_UNITS);
    return {
      label: name,
      value: auto ? metricText(auto.metric as Metric, score) : score.toLocaleString("ja-JP"),
      note: auto ? [auto.toolVersion, auto.conditions].filter(Boolean).join("・") || null : null,
      ...(base && { baseline: metricText(base.metric as Metric, base.median) }),
    };
  });
}
