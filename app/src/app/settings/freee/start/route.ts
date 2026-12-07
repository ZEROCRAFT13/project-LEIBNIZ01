import { NextResponse } from "next/server";
import { canFinance, getViewer } from "@/lib/auth/session";
import { FREEE_STATE_COOKIE, freeeAuthorizeUrl, freeeConfigFromEnv, newFreeeState } from "@/lib/freee/client";

// 「freee に接続」を押したとき。使い捨ての値（state）を Cookie に入れて、freee の同意の画面へ送る。
// 代表・管理だけ。外に何かを送る操作ではない（freee から読み書きする許可をもらうだけ）。

export async function GET() {
  const config = freeeConfigFromEnv();
  const base = config?.appUrl ?? process.env.APP_URL ?? "http://localhost:3000";
  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login?next=/settings/freee", base));
  if (!canFinance(viewer)) return NextResponse.redirect(new URL("/?denied=1", base));
  if (!config) return NextResponse.redirect(new URL("/settings/freee?error=not_configured", base));

  const state = newFreeeState();
  const res = NextResponse.redirect(freeeAuthorizeUrl(config, state));
  res.cookies.set(FREEE_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/settings/freee",
    maxAge: 600, // 10分以内に戻ってこなければやり直し
  });
  return res;
}
