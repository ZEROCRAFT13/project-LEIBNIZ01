import { NextResponse, type NextRequest } from "next/server";
import { canFinance, getViewer } from "@/lib/auth/session";
import { companyAllowed, exchangeFreeeCode, FREEE_STATE_COOKIE, freeeConfigFromEnv, getFreeeCompanyName } from "@/lib/freee/client";
import { saveFreeeConnection } from "@/lib/freee/connection";

// freee の同意の画面から戻ってきたとき。state を照らし合わせ、コードをトークンに替えて、暗号化して保存する。
// トークンやコードはログにもエラーの文にも出さない。

export async function GET(request: NextRequest) {
  const config = freeeConfigFromEnv();
  const base = config?.appUrl ?? process.env.APP_URL ?? request.url;
  const back = (q: string) => {
    const res = NextResponse.redirect(new URL(`/settings/freee?${q}`, base));
    res.cookies.delete({ name: FREEE_STATE_COOKIE, path: "/settings/freee" });
    return res;
  };

  const viewer = await getViewer();
  if (!viewer) return NextResponse.redirect(new URL("/login?next=/settings/freee", base));
  if (!canFinance(viewer)) return NextResponse.redirect(new URL("/?denied=1", base));
  if (!config) return back("error=not_configured");

  const params = request.nextUrl.searchParams;
  if (params.get("error")) return back("error=cancelled");
  const state = request.cookies.get(FREEE_STATE_COOKIE)?.value;
  const code = params.get("code");
  if (!state || !code || params.get("state") !== state) return back("error=expired");

  try {
    const tokens = await exchangeFreeeCode(config, code);
    if (!tokens.companyId) return back("error=no_company");
    // 検証は試しの事業所、本番は本番の事業所だけ（FREEE_COMPANY_ID）。違えば保存しない
    // 選ばれた事業所の ID（秘密ではない）を画面に出し、FREEE_COMPANY_ID を正しく直せるようにする
    if (!companyAllowed(config, tokens.companyId)) return back(`error=wrong_company&chosen=${tokens.companyId}`);
    const name = await getFreeeCompanyName(tokens.accessToken, tokens.companyId);
    await saveFreeeConnection(viewer.user.id, config, tokens, tokens.companyId, name);
  } catch (e) {
    console.warn(`freee につなげませんでした: ${e instanceof Error ? e.message : "不明なエラー"}`);
    return back("error=failed");
  }
  return back("connected=1");
}
