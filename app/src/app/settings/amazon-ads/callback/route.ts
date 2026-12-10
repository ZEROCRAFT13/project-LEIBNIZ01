import { NextResponse, type NextRequest } from "next/server";
import { ADS_STATE_COOKIE, adsConfigFromEnv, jpSellerProfiles } from "@/lib/amazon-ads/calc";
import { exchangeAdsCode, listAdsProfiles } from "@/lib/amazon-ads/client";
import { saveAdsConnection } from "@/lib/amazon-ads/connection";
import { canFinance, getViewer } from "@/lib/auth/session";

// Amazon の同意の画面から戻ってきたとき。state を照らし合わせ、コードをトークンに替え、暗号化して保存する。
// 日本の出品者のプロファイルが1つだけならそれに決める（2つ以上なら画面で選ぶ）。トークンやコードはログにもエラーの文にも出さない。

export async function GET(request: NextRequest) {
  const config = adsConfigFromEnv();
  const base = config?.appUrl ?? process.env.APP_URL ?? request.url;
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/settings/amazon-ads?${q}`, base));
    res.cookies.delete({ name: ADS_STATE_COOKIE, path: "/settings/amazon-ads" });
    return res;
  };

  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login?next=/settings/amazon-ads", base));
  if (!canFinance(viewer)) return NextResponse.redirect(new URL("/?denied=1", base));
  if (!config) return back("error=not_configured");

  const params = request.nextUrl.searchParams;
  if (params.get("error")) return back("error=cancelled");
  const state = request.cookies.get(ADS_STATE_COOKIE)?.value ?? "";
  const code = params.get("code");
  if (!state || !code || params.get("state") !== state) return back("error=expired");

  try {
    const tokens = await exchangeAdsCode(config, code);
    const profiles = jpSellerProfiles(await listAdsProfiles({ accessToken: tokens.accessToken, clientId: config.clientId }));
    if (profiles.length === 0) return back("error=no_profile");
    await saveAdsConnection(viewer.user.id, config, tokens.refreshToken, profiles.length === 1 ? profiles[0] : null);
  } catch (e) {
    console.warn(`Amazon 広告につなげませんでした: ${e instanceof Error ? e.message : "不明なエラー"}`);
    return back("error=failed");
  }
  return back("connected=1");
}
