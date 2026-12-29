"use server";

import { productDetail, type ProductDetail } from "@/lib/product-page";

// お客様が使う、ログインなしの処理。管理番号と製品シリアルの両方が合うときだけ、見せてよいものを返す（lib/product-page）。
// 製品シリアルは URL に入れず、ここに本文で送る（アクセスの記録に残さない）。書き込みはしない。
export async function lookUpProduct(mgmtNo: string, serial: string): Promise<ProductDetail | null> {
  return productDetail(mgmtNo, serial);
}
