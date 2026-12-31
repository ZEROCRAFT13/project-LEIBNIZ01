// 検査アプリ（bench/、C#）が送る形を、基幹システムが読めるか。同じ見本を、C# のテスト（bench/Tests/CoreTests.cs）でも使う
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { METRIC_KEYS, parseBenchReport } from "@/lib/benchmark-calc";

const read = (path: string) => readFileSync(join(__dirname, "../../../bench", path), "utf8");

it("検査アプリの見本を、落とさずに読める", () => {
  const r = parseBenchReport(JSON.parse(read("Tests/report.sample.json")));
  expect(r).toMatchObject({
    ok: true,
    value: {
      parts: { cpu: "AMD Ryzen 7 9700X 8-Core Processor", gpus: ["NVIDIA GeForce RTX 5070"], disks: [{ serial: "S7X1ABC12345" }] },
      results: [{ metric: "cpu_max_c", value: 81.5 }, { metric: "gpu_max_c", error: "読めませんでした" }, { metric: "ssd_seq_read", value: 7012, conditions: "1MiB・キュー8・10秒" }],
    },
  });
});

it("項目の名前は、両方で同じ", () => {
  const names = [...read("Core/Report.cs").matchAll(/public const string \w+ = "(\w+)";/g)].map((m) => m[1]);
  expect(names.sort()).toEqual([...METRIC_KEYS].sort());
});
