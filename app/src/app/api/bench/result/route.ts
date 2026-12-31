import { type NextRequest } from "next/server";
import { benchTokenKnown, submitBenchmark } from "@/lib/benchmark";
import { benchToken, parseBenchReport } from "@/lib/benchmark-calc";

// 出荷前の自動検査：検査アプリ（bench/）が、結果をまとめて1回送る窓口。鍵（Authorization: Bearer zbb_…）で、どの個体の検査かが決まる。
// 通信が切れて送り直されても、2回目は何も変えずに同じ答えを返す。

const MAX_BODY = 32_768;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const token = benchToken(request.headers.get("authorization"));
  if (!token || !(await benchTokenKnown(token))) return Response.json({ error: "鍵がちがうか、期限が切れています" }, { status: 401, headers: NO_STORE });
  const text = await request.text();
  if (text.length > MAX_BODY) return new Response("Payload Too Large", { status: 413 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const report = parseBenchReport(body);
  if (!report.ok) return Response.json({ error: report.error }, { status: 400, headers: NO_STORE });
  const r = await submitBenchmark(token, report.value);
  if (r.status === "closed") return Response.json({ error: "この検査は、取り消されたか、もう受け付けていません" }, { status: 409, headers: NO_STORE });
  return Response.json({ partWarnings: r.partWarnings }, { headers: NO_STORE });
}
