import { NextResponse } from "next/server";
import { canPurchase, getViewer } from "@/lib/auth/session";
import { GMAIL_STATE_COOKIE, gmailAuthorizeUrl, gmailConfigFromEnv, newGmailStart } from "@/lib/gmail/client";

// 「Gmail につなぐ」を押したとき。使い捨ての値（state と PKCE）を Cookie に入れて、Google の同意の画面へ送る。
// 代表・工場長だけ。頼むのはメールを読む権限だけ（送ったり消したりはできない）。

export async function GET() {
  const config = gmailConfigFromEnv();
  const base = config?.appUrl ?? process.env.APP_URL ?? "http://localhost:3000";
  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login?next=/settings/gmail", base));
  if (!canPurchase(viewer)) return NextResponse.redirect(new URL("/?denied=1", base));
  if (!config) return NextResponse.redirect(new URL("/settings/gmail?error=not_configured", base));

  const start = newGmailStart();
  const res = NextResponse.redirect(gmailAuthorizeUrl(config, start));
  res.cookies.set(GMAIL_STATE_COOKIE, `${start.state}.${start.verifier}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/settings/gmail",
    maxAge: 600,
  });
  return res;
}
