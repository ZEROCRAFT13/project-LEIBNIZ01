import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { gmailConfigFromEnv } from "@/lib/gmail/client";
import { getGmailConnection } from "@/lib/gmail/connection";
import { importPurchaseMails } from "@/lib/gmail/import";
import { runClaudeFallbacks } from "@/lib/ai/fallback";
import { runPurchaseAutomation } from "@/lib/purchase-auto";

// 仕入れ用のアドレスの注文・発送のメールを読んで、仕入れを自動で登録する（Cloud Scheduler から10分ごと）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ（本文は返さない）。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = gmailConfigFromEnv();
  if (!config) return Response.json({ ok: true, connected: false, note: "Gmail の鍵がない環境" });
  if (!(await getGmailConnection())) return Response.json({ ok: true, connected: false });
  // 60日分を探す（読んだメールは飛ばす）。まだ読んでいないメールが多いときも、1回150通ずつ、最後まで自動で読む
  const r = await importPurchaseMails(config, { kind: "system" }, "scheduled", 60);
  // 事務所の LLM で読めなかったものは Claude に回し（伏せ字にして）、読めた注文は自動で仕入れにする（後仕入れの自動化）
  const fallback = await runClaudeFallbacks();
  const auto = await runPurchaseAutomation();
  return Response.json(r.ok ? { ok: true, connected: true, summary: r.summary, fallback, auto } : { ok: false, connected: true, fallback, auto }, { status: r.ok ? 200 : 502 });
}
