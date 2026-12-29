import { type NextRequest } from "next/server";
import { syncFbaInventory } from "@/lib/amazon/fba-sync";
import { jobSecretOk } from "@/lib/amazon/job-auth";
import { createSpApi, spApiConfigFromEnv } from "@/lib/amazon/sp-api";
import { updateFbmPlanTasks } from "@/lib/fbm-plan";
import { stepListingsImport } from "@/lib/amazon/listings-report";
import { stepShipmentImport } from "@/lib/amazon/shipment-report";
import { stepTrafficImport } from "@/lib/amazon/traffic-report";
import { ensureVarianceTask } from "@/lib/listing/variance";
import { settlePendingRegistrations } from "@/lib/registration";

// FBA の在庫と販売ペースの取り込み（Cloud Scheduler から1時間ごとに呼ぶ）。
// あわせて、自社出荷の作り置き・出品数の直しの ToDo を見直す（lib/fbm-plan.ts）。
// 出品詳細レポート（セラー SKU と ASIN）も1日1回読み込む（頼む → 次の回で取る。機種へのひもづけは人が画面で決める）。
// 合言葉（Authorization: Bearer …）がないと動かない。返すのは件数だけ。

export async function POST(request: NextRequest) {
  if (!jobSecretOk(request.headers.get("authorization"))) return new Response("Unauthorized", { status: 401 });
  const config = spApiConfigFromEnv();
  if (!config) return Response.json({ ok: false, error: "SP-API のキーが設定されていません" }, { status: 503 });
  const api = createSpApi(config);
  const r = await syncFbaInventory(api, "incremental");
  let listings = null;
  try {
    listings = (await stepListingsImport(api)).status;
  } catch {
    // 次の回（1時間後）にやり直す
  }
  // ビジネスレポート（セッション・成約率。広告の週1回の診断の材料）を1歩すすめる
  let traffic = null;
  try {
    traffic = (await stepTrafficImport(api)).status;
  } catch {
    // 次の回にやり直す
  }
  // お客様への発送日（FBA の出荷レポート。保証と製品登録の期限の材料）を1歩すすめる
  let shipments = null;
  try {
    shipments = (await stepShipmentImport(api)).status;
  } catch {
    // 次の回にやり直す
  }
  // 発送の記録を待っている製品登録を、確かめ直す
  let registrations = null;
  try {
    registrations = await settlePendingRegistrations();
  } catch {
    // 次の回にやり直す
  }
  // 毎月初め：先月の見込みと実績の差を確認する ToDo（月に1回）
  try {
    await ensureVarianceTask();
  } catch {
    // 次の回にやり直す
  }
  let fbmPlan = null;
  try {
    fbmPlan = await updateFbmPlanTasks();
  } catch {
    // 次の回（1時間後）にやり直す
  }
  // 毎月初め：先月の見込みと実績の差を確認する ToDo（月に1回）
  try {
    await ensureVarianceTask();
  } catch {
    // 次の回にやり直す
  }
  return Response.json({ ...r, fbmPlan, listings, traffic, shipments, registrations }, { status: r.ok ? 200 : 502 });
}
