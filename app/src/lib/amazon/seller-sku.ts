// セラー SKU の形。Amazon にもうある出品を読むときと、機種にひもづけるときに使う。
//   ・Amazon では空白や日本語も使えるので、間の空白と日本語を許す。前後の空白・改行・タブなどは許さない。40文字まで
//   ・DB の制約（0122_seller_sku_any_text.sql）と同じ決まり
//   ・これから出品台帳で付ける SKU は、これより厳しく「半角・空白なし」のまま（listing/ 側で確かめる）
export function isSellerSku(s: string): boolean {
  return s === s.trim() && /^[^\p{Cc}]{1,40}$/u.test(s);
}
