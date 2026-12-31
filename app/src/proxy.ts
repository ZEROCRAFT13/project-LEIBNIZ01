import { NextResponse, type NextRequest } from "next/server";

// ログインの Cookie がなければ、ログイン画面へ回す（早めの振り分けだけ）。
// 本当の確認（鍵が有効か・権限があるか）は、各画面と処理の require〜 で DB を見て行う。
export function proxy(request: NextRequest) {
  if (request.cookies.has("zb_session")) return NextResponse.next();
  const next = request.nextUrl.pathname + request.nextUrl.search;
  const url = new URL("/login", request.url);
  if (next !== "/") url.searchParams.set("next", next);
  return NextResponse.redirect(url);
}

export const config = {
  // ログイン画面・Google から戻る窓口・画像や部品のファイル・スマホへの知らせの受け口（/sw.js）は、ログインなしで開ける。
  // 出品台帳の商品画像（/listing-images/。Amazon が読みに来る）と、画像を作るフォント・既定のロゴもログインなしで開ける（商品画像だけ。素材は /listing/files/ でログインが要る）
  // 定期実行の窓口（/api/jobs/）は Cookie ではなく合言葉で確かめる（各 route.ts の jobSecretOk）。/api/health は動いているかの確認だけ
  // ローカルLLMサーバーの窓口（/api/ai/worker/）は worker ごとの合言葉で確かめる（lib/ai/gateway の authenticateWorker）
  // 出荷前の自動検査の窓口（/api/bench/）は、一度きりのコードと、それに替えた短い期限の鍵で確かめる（lib/benchmark）
  // LINE からの知らせの受け口（/api/line/webhook）は、LINE の署名で確かめる（lib/line/calc の lineSignatureOk）
  // 製品登録のページ（/r/管理番号。本体のシールの QR から、お客様が開く）もログインなしで開ける
  matcher: ["/((?!login|r/|sw\\.js|auth/|api/jobs/|api/ai/worker/|api/bench/|api/line/|api/health|listing-images/|listing-assets/|listing-fonts/|_next/static|_next/image|favicon\\.ico).*)"],
};
