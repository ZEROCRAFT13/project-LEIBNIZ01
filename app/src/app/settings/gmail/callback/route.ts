import { NextResponse, type NextRequest } from "next/server";
import { canPurchase, getViewer } from "@/lib/auth/session";
import { addressAllowed, exchangeGmailCode, GMAIL_STATE_COOKIE, gmailConfigFromEnv, gmailGet } from "@/lib/gmail/client";
import { saveGmailConnection } from "@/lib/gmail/connection";

// Google の同意の画面から戻ってきたとき。state を照らし合わせ、コードをトークンに替え、
// つないだアドレスが会社のアドレス（決めていればそのアドレス）か確かめてから、暗号化して保存する。
// トークンやコードはログにもエラーの文にも出さない。

export async function GET(request: NextRequest) {
  const config = gmailConfigFromEnv();
  const base = config?.appUrl ?? process.env.APP_URL ?? request.url;
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/settings/gmail?${q}`, base));
    res.cookies.delete({ name: GMAIL_STATE_COOKIE, path: "/settings/gmail" });
    return res;
  };

  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login?next=/settings/gmail", base));
  if (!canPurchase(viewer)) return NextResponse.redirect(new URL("/?denied=1", base));
  if (!config) return back("error=not_configured");

  const params = request.nextUrl.searchParams;
  if (params.get("error")) return back("error=cancelled");
  const [state, verifier] = (request.cookies.get(GMAIL_STATE_COOKIE)?.value ?? "").split(".");
  const code = params.get("code");
  if (!state || !verifier || !code || params.get("state") !== state) return back("error=expired");

  try {
    const tokens = await exchangeGmailCode(config, code, { state, verifier });
    const profile = (await gmailGet(tokens.accessToken, "/profile", {})) as { emailAddress?: unknown };
    const email = typeof profile.emailAddress === "string" ? profile.emailAddress : "";
    if (!email || !addressAllowed(config, email)) return back("error=wrong_address");
    await saveGmailConnection(viewer.user.id, config, tokens.refreshToken, email, tokens.canSend);
  } catch (e) {
    console.warn(`Gmail につなげませんでした: ${e instanceof Error ? e.message : "不明なエラー"}`);
    return back(e instanceof Error && e.message.includes("権限") ? "error=no_scope" : "error=failed");
  }
  return back("connected=1");
}
