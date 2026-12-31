import { type NextRequest } from "next/server";
import { claimBenchmark } from "@/lib/benchmark";
import { parseAppVersion, parseBenchCode } from "@/lib/benchmark-calc";

// 出荷前の自動検査：検査アプリ（bench/）が、画面に出た一度きりのコードを、結果を送る鍵に替える窓口。
// 返すのは、鍵と、確かめるための管理番号・機種名だけ。

const MAX_BODY = 1_024;
const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const text = await request.text();
  if (text.length > MAX_BODY) return new Response("Payload Too Large", { status: 413 });
  let body: { code?: unknown; version?: unknown } | null = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const version = parseAppVersion(body?.version);
  if (!version) return Response.json({ error: "version を送ってください" }, { status: 400, headers: NO_STORE });
  const code = parseBenchCode(body?.code);
  if (!code) return Response.json({ error: "コードは8文字です" }, { status: 400, headers: NO_STORE });
  const r = await claimBenchmark(code, version);
  if (r.status === "busy") return Response.json({ error: "コードのまちがいが続いたので、しばらく受け付けません。10分ほど待ってください" }, { status: 429, headers: NO_STORE });
  if (r.status === "invalid") return Response.json({ error: "コードがちがうか、期限が切れています。画面で新しいコードを出してください" }, { status: 401, headers: NO_STORE });
  return Response.json({ token: r.token, mgmtNo: r.mgmtNo, name: r.name }, { headers: NO_STORE });
}
