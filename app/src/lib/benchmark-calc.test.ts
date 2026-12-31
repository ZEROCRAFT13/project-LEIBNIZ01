import { describe, expect, it } from "vitest";
import { benchToken, comparePartWarnings, cpuModel, formatBenchCode, gpuModel, mergeAutoResults, metricText, parseBenchCode, parseBenchReport, reportChecks, reportScores, type RegisteredPart } from "@/lib/benchmark-calc";

const report = (results: unknown, parts: unknown = {}) => parseBenchReport({ parts, results });

describe("コードと鍵", () => {
  it("全角・小文字・ハイフンを許し、使わない文字は断る", () => {
    expect(parseBenchCode("abcd-2345")).toBe("ABCD2345");
    expect(parseBenchCode("ＡＢＣＤ ２３４５")).toBe("ABCD2345");
    for (const bad of ["ABCD234", "ABCD2341", "ABCDO345", "", null, 12345678]) expect(parseBenchCode(bad)).toBeNull();
    expect(formatBenchCode("ABCD2345")).toBe("ABCD-2345");
  });
  it("鍵は zbb_ の形だけ", () => {
    const t = `zbb_${"a".repeat(43)}`;
    expect(benchToken(`Bearer ${t}`)).toBe(t);
    for (const bad of [null, t, `Bearer zbw_${"a".repeat(43)}`, `Bearer ${t}x`]) expect(benchToken(bad)).toBeNull();
  });
});

describe("送られてきた結果", () => {
  it("けたをそろえ、測れなかった理由も受け取る", () => {
    const r = report([
      { metric: "cpu_max_c", value: 81.25 },
      { metric: "ssd_seq_read", value: 7012.6, toolVersion: "DiskSpd 2.2", conditions: "1MiB Q8T1" },
      { metric: "gpu_max_c", error: "センサーが\n読めません" },
    ]);
    expect(r).toMatchObject({
      ok: true,
      value: { results: [{ value: 81.3, error: null }, { value: 7013, toolVersion: "DiskSpd 2.2" }, { value: null, error: "センサーが 読めません" }] },
    });
  });
  it.each([
    ["知らない項目", [{ metric: "price", value: 1 }]],
    ["同じ項目が2つ", [{ metric: "cpu_max_c", value: 1 }, { metric: "cpu_max_c", value: 2 }]],
    ["値も理由もない", [{ metric: "cpu_max_c" }]],
    ["値と理由の両方", [{ metric: "cpu_max_c", value: 1, error: "x" }]],
    ["上限を超える", [{ metric: "cpu_max_c", value: 151 }]],
    ["負", [{ metric: "cpu_max_c", value: -1 }]],
    ["0 は測れていない", [{ metric: "cpu_max_c", value: 0 }]],
    ["文字", [{ metric: "cpu_max_c", value: "80" }]],
    ["空", []],
    ["並びでない", {}],
  ])("%s は断る", (_, results) => expect(report(results).ok).toBe(false));
  it("部品は、読めたものだけを残す", () => {
    const r = report([{ metric: "cpu_max_c", value: 80 }], { cpu: " AMD Ryzen 7 9700X ", gpus: ["RTX 5070", 3], disks: [{ model: "X", serial: "S1" }, { model: "Y" }, null] });
    expect(r).toMatchObject({ ok: true, value: { parts: { cpu: "AMD Ryzen 7 9700X", gpus: ["RTX 5070"], disks: [{ model: "X", serial: "S1" }] } } });
  });
  it("表示", () => {
    expect(metricText("cpu_max_c", 80)).toBe("80.0 ℃");
    expect(metricText("cinebench_multi", 12345)).toBe("12,345 点");
  });
});

describe("部品の型番", () => {
  it.each([
    ["AMD Ryzen 7 9700X 8-Core Processor", "9700X"],
    ["Ryzen 5 9600X", "9600X"],
    ["AMD Ryzen 7 9800X3D 8-Core Processor", "9800X3D"],
    ["Intel(R) Core(TM) Ultra 7 265K", "265K"],
    ["13th Gen Intel(R) Core(TM) i7-13700K", "13700K"],
    ["Intel Core i5 14400F", "14400F"],
    ["なにか", null],
  ])("CPU %s", (name, model) => expect(cpuModel(name)).toBe(model));
  it.each([
    ["NVIDIA GeForce RTX 5070", "RTX5070"],
    ["GeForce RTX 5070 12GB", "RTX5070"],
    ["RTX5060TI-A16G", "RTX5060TI"],
    ["NVIDIA GeForce RTX 5070 Ti", "RTX5070TI"],
    ["GeForce RTX 4070 Ti SUPER", "RTX4070TISUPER"],
    ["AMD Radeon RX 9070 XT", "RX9070XT"],
    ["Intel(R) Arc(TM) B580 Graphics", "ARCB580"],
    ["AMD Radeon(TM) Graphics", null],
  ])("GPU %s", (name, model) => expect(gpuModel(name)).toBe(model));
});

describe("登録した部品と比べる", () => {
  const reg: RegisteredPart[] = [
    { category: "cpu", maker: "AMD", name: "Ryzen 7 9700X", modelNo: "100-100001404WOF", serial: "C1" },
    { category: "gpu", maker: "A", name: "GeForce RTX 5070 12GB", modelNo: "RTX5070-A12G", serial: "G1" },
    { category: "ssd", maker: "S", name: "NVMe SSD 1TB", modelNo: "NV4", serial: "S7X1-ABC12345" },
  ];
  const pc = { cpu: "AMD Ryzen 7 9700X 8-Core Processor", gpus: ["AMD Radeon(TM) Graphics", "NVIDIA GeForce RTX 5070"], disks: [{ model: "USB", serial: "U1" }, { model: "NV4", serial: "S7X1ABC12345_00000001." }] };
  it("合えば何も言わない", () => expect(comparePartWarnings(reg, pc)).toEqual([]));
  it("ちがえば、どれがちがうかを出す", () => {
    const w = comparePartWarnings(reg, { cpu: "AMD Ryzen 5 9600X 6-Core Processor", gpus: ["NVIDIA GeForce RTX 5070 Ti"], disks: [] });
    expect(w).toHaveLength(3);
    expect(w[0]).toContain("CPU がちがいます");
    expect(w[1]).toContain("GPU がちがう");
    expect(w[2]).toContain("SSD のシリアル");
  });
  it("読めなければ、読めないと言う。登録に型番がなければ比べない", () => {
    expect(comparePartWarnings(reg, { cpu: null, gpus: [], disks: pc.disks })).toHaveLength(2);
    expect(comparePartWarnings([{ category: "cpu", maker: "", name: "その他", modelNo: "X", serial: null }], pc)).toEqual([]);
  });
});

describe("検品の記録に入れる", () => {
  it("測れた項目は測った値に置きかえ、測れなかった項目は人が入れた値のまま。点数は手の分の前に並ぶ", () => {
    expect(
      mergeAutoResults({ result: "pass", stressTestMinutes: "999", maxCpuTempC: "1", maxGpuTempC: "70", noiseDb: "38", benchNames: ["3DMark"], benchScores: ["5"] }, [
        { metric: "stress_minutes", value: 60 },
        { metric: "cpu_max_c", value: 81.5 },
        { metric: "gpu_max_c", value: null },
        { metric: "cinebench_multi", value: 1200 },
        { metric: "ssd_seq_read", value: null },
      ]),
    ).toEqual({ result: "pass", stressTestMinutes: "60", maxCpuTempC: "81.5", maxGpuTempC: "70", noiseDb: "38", benchNames: ["Cinebench マルチ", "3DMark"], benchScores: ["1200", "5"] });
  });
});

describe("検査成績書の行", () => {
  it("OK を付けた項目と、測った値だけを出す", () => {
    const rows = reportChecks({ checklist: { "メモリテストでエラーなし": true, "SSD の健康状態が正常（CrystalDiskInfo など）": "na" }, stressTestMinutes: 60, maxCpuTempC: 81.5, maxGpuTempC: null });
    expect(rows.map((r) => `${r.label} ${r.value}`)).toEqual(["メモリテスト エラーなし", "負荷試験 60分 完了", "検査中の CPU 最高温度 81.5 ℃"]);
    expect(reportChecks({ checklist: { "メモリテストでエラーなし": false }, stressTestMinutes: null, maxCpuTempC: null, maxGpuTempC: null })).toEqual([]);
  });
  it("自動の点数には単位と条件、手の点数はそのまま", () => {
    expect(
      reportScores([{ name: "SSD 連続読み込み", score: 7012 }, { name: "3DMark", score: 22000 }], [{ metric: "ssd_seq_read", toolVersion: "DiskSpd 2.2", conditions: "1MiB Q8T1" }]),
    ).toEqual([{ label: "SSD 連続読み込み", value: "7,012 MB/s", note: "DiskSpd 2.2・1MiB Q8T1" }, { label: "3DMark", value: "22,000", note: null }]);
  });
  it("基準は、台数がたまった項目にだけ付ける", () => {
    const row = (units: number) => reportScores([{ name: "Cinebench マルチ", score: 4650 }], [{ metric: "cinebench_multi", toolVersion: null, conditions: null }], [{ metric: "cinebench_multi", median: 4700, units }])[0];
    expect(row(5).baseline).toBe("4,700 点");
    expect(row(4).baseline).toBeUndefined();
  });
});
