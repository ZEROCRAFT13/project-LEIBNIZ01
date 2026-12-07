import { type NextRequest } from "next/server";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { freeeConfigFromEnv } from "@/lib/freee/client";
import { freeeKeepalive } from "@/lib/freee/connection";

// freee のトークンを毎日更新しておく（Cloud Scheduler から呼ぶ。90日使わないと切れるため）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのはつながっているかどうかだけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = freeeConfigFromEnv();
  if (!config) return Response.json({ ok: true, connected: false, note: "freee の鍵がない環境" });
  const r = await freeeKeepalive(config);
  return Response.json({ ok: r.ok, connected: r.connected }, { status: r.ok ? 200 : 502 });
}
