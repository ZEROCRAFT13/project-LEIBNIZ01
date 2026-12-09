import { type NextRequest } from "next/server";
import { bearerToken } from "@/lib/ai/gateway-calc";
import { authenticateWorker, parseWorkerResult, submitResult } from "@/lib/ai/gateway";

// worker が仕事の結果を返す窓口（AIゲートウェイ）。出力はここで確かめてから残す（個人情報は種類ごとに決めた場所だけ）。

const MAX_BODY = 80_000;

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
  const result = parseWorkerResult(body);
  if (!result) return Response.json({ error: "結果の形がちがいます" }, { status: 400 });
  const r = await submitResult(worker, result);
  if (!r.ok) return Response.json({ error: r.message }, { status: 409 });
  return Response.json(r, { headers: { "Cache-Control": "no-store" } });
}
