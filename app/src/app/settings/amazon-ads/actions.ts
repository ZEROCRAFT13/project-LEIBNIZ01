"use server";

import { refresh } from "next/cache";
import { adsConfigFromEnv, jpSellerProfiles } from "@/lib/amazon-ads/calc";
import { listAdsProfiles } from "@/lib/amazon-ads/client";
import { disconnectAds, getAdsAccess, setAdsProfile } from "@/lib/amazon-ads/connection";
import { syncAds } from "@/lib/amazon-ads/sync";
import { requireFinance } from "@/lib/auth/session";
import { todayJst } from "@/lib/format";

// Amazon 広告の接続の操作。最初に requireFinance で「代表・管理がログインしているか」を確かめる。読むだけで、広告の設定は変えない。

export type AdsState = { ok: boolean; message: string; at: number } | null;

export async function adsAction(_prev: AdsState, formData: FormData): Promise<AdsState> {
  const viewer = await requireFinance("/settings/amazon-ads");
  const done = (ok: boolean, message: string) => {
    if (ok) refresh();
    return { ok, message, at: Date.now() };
  };
  const config = adsConfigFromEnv();
  if (!config) return done(false, "この環境には広告 API の鍵がありません。");
  const op = formData.get("op");
  const actor = { kind: "user" as const, userId: viewer.user.id };

  if (op === "profile") {
    // 選んだプロファイルが、本当に日本の出品者のものか、もう一度 Amazon に聞いて確かめる
    const access = await getAdsAccess(config, actor);
    if (!access.ok) return done(false, access.error);
    const profiles = jpSellerProfiles(await listAdsProfiles({ accessToken: access.accessToken, clientId: config.clientId }));
    const chosen = profiles.find((p) => p.profileId === formData.get("profileId"));
    if (!chosen) return done(false, "そのプロファイルは選べません。");
    const set = await setAdsProfile(viewer.user.id, chosen);
    return done(set, set ? "プロファイルを決めました。「今すぐ読み込む」で実績を取りに行けます。" : "つないでいません。");
  }
  if (op === "sync") {
    const r = await syncAds(config, actor, "manual", todayJst());
    if (!r.ok) return done(false, `読めませんでした：${r.error}`);
    const s = r.summary;
    return done(
      true,
      `${s.downloaded > 0 ? `レポートを${s.downloaded}つ取り込みました（${s.rows}行）。` : ""}${s.requested ? "新しいレポートを頼みました（できるまで数分〜数十分。次の読み込みで入ります）。" : `レポートができるのを待っています（${s.pending}つ）。`}`,
    );
  }
  if (op === "disconnect") {
    if (formData.get("sure") !== "1") return done(false, "確かめのチェックを入れてください。");
    const d = await disconnectAds(viewer.user.id);
    return done(d, d ? "接続を解除しました（読み込んだ実績は残ります）。" : "つないでいません。");
  }
  return done(false, "操作がわかりません。");
}
