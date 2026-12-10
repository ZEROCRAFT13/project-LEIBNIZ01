import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { ADS_STATE_COOKIE, adsAuthorizeUrl, adsConfigFromEnv } from "@/lib/amazon-ads/calc";
import { canFinance, getViewer } from "@/lib/auth/session";

// 「Amazon 広告につなぐ」を押したとき。使い捨ての値（state）を Cookie に入れて、Amazon の同意の画面（極東）へ送る。
// 代表・管理だけ。広告の設定は変えない（読むだけ）が、Amazon の権限はキャンペーン管理の単位でしか頼めない。

export async function GET() {
  const config = adsConfigFromEnv();
  const base = config?.appUrl ?? process.env.APP_URL ?? "http://localhost:3000";
  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login?next=/settings/amazon-ads", base));
  if (!canFinance(viewer)) return NextResponse.redirect(new URL("/?denied=1", base));
  if (!config) return NextResponse.redirect(new URL("/settings/amazon-ads?error=not_configured", base));

  const state = randomBytes(32).toString("base64url");
  const res = NextResponse.redirect(adsAuthorizeUrl(config, state));
  res.cookies.set(ADS_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/settings/amazon-ads",
    maxAge: 600,
  });
  return res;
}
