// ブランド（会社）ごとに変える表示。環境ごとの設定で決める（別の会社のブランドにも同じコードを使うため）
//   ZB_BRAND_NAME … 画面の名前・シールの印字・ブラウザのタブなど。空なら ZERO-BIT
//   ZB_BRAND_LOGO … 商品画像の既定のロゴ。空なら同梱のロゴ（Zero-Craft）、none なら同梱のロゴを使わない（素材に上げたロゴを選ぶ）
// 画面の題（metadata）はビルドのときに決まるので、反映ではコンテナを作るときにも同じ値を渡す（Dockerfile の ARG）。

const DEFAULT_NAME = "ZERO-BIT";

/** 表示する名前（制御文字は落とし、30文字まで。空なら ZERO-BIT） */
export function brandName(env: Record<string, string | undefined> = process.env): string {
  const t = (env.ZB_BRAND_NAME ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return t && t.length <= 30 ? t : DEFAULT_NAME;
}

// お客様に見せる名前。社内の名前（ZB_BRAND_NAME）とちがうブランドだけ書く。改名するときは右側だけを直す
// （個人情報の取り扱いの文面にも、この名前が入る）
const CUSTOMER_NAMES: Record<string, string> = { "ZERO-BIT": "Zero-Craft", "LUX GAMING": "LUXARC" };

/** お客様に見せる名前（QR のページ・確認コードのメール・シールの印字） */
export function customerBrandName(env: Record<string, string | undefined> = process.env): string {
  const name = brandName(env);
  return CUSTOMER_NAMES[name] ?? name;
}

/** 英数字だけの名前（Amazon への User-Agent など、日本語を使えないところ） */
export function brandAscii(env: Record<string, string | undefined> = process.env): string {
  const t = brandName(env).replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return t || DEFAULT_NAME;
}

/** 同梱のロゴ（Zero-Craft）を商品画像の既定にするか */
export function brandHasDefaultLogo(env: Record<string, string | undefined> = process.env): boolean {
  return (env.ZB_BRAND_LOGO ?? "").trim().toLowerCase() !== "none";
}
