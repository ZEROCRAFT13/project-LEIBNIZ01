import { type NextRequest } from "next/server";
import { syncAmazonFinance } from "@/lib/amazon/finance-sync";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { createSpApi, spApiConfigFromEnv } from "@/lib/amazon/sp-api";

// Amazon の入金と取引の取り込み（Cloud Scheduler から毎日呼ぶ）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = spApiConfigFromEnv();
  if (!config) return Response.json({ ok: false, error: "SP-API のキーが設定されていません" }, { status: 503 });
  const r = await syncAmazonFinance(createSpApi(config), "incremental");
  return Response.json(r, { status: r.ok ? 200 : 502 });
}
