import { type NextRequest } from "next/server";
import { bearerToken, parseWorkerHello } from "@/lib/ai/gateway-calc";
import { authenticateWorker, claimJob } from "@/lib/ai/gateway";

// 事務所のローカルLLMサーバー（worker）が仕事を1件取りに来る窓口（AIゲートウェイ）。
// 合言葉（Authorization: Bearer zbw_…）と、worker が使っているモデルの名前・ID・worker の版を送る。
// 返すのは、仕事（Ollama への指示）か、仕事がない・モデルが固定されていない・モデルが合わない、のどれか。

const MAX_BODY = 4_096;

export async function POST(request: NextRequest) {
  const token = bearerToken(request.headers.get("authorization"));
  const worker = token ? await authenticateWorker(token) : null;
  if (!worker) return new Response("Unauthorized", { status: 401 });
  const text = await request.text();
  if (text.length > MAX_BODY) return new Response("Payload Too Large", { status: 413 });
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  const hello = parseWorkerHello(body);
  if (!hello) return Response.json({ error: "model・digest・version を送ってください" }, { status: 400 });
  const r = await claimJob(worker, hello);
  return Response.json(r, { headers: { "Cache-Control": "no-store" } });
}
