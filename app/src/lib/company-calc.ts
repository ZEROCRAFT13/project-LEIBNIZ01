// 自社の情報（納品書・請求書に載せる）の確かめ方と、部品の販売の書類の組み立て（DB を使わない）。

export type CompanyProfile = {
  name: string;
  /** 肩書と氏名。個人情報の取り扱いのページに載せる（載せないブランドでは空） */
  representative: string | null;
  postalCode: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  invoiceRegNo: string | null;
  bankAccount: string | null;
  paymentTermsDays: number;
};

const text = (v: unknown) => (typeof v === "string" ? v.normalize("NFKC").replace(/\s+/g, " ").trim() : "");

/** 画面から入れた自社の情報を確かめる（空の項目は「載せない」） */
export function parseCompanyProfile(input: Record<string, unknown>): { ok: true; value: CompanyProfile } | { ok: false; message: string } {
  const name = text(input.name);
  if (name.length < 1 || name.length > 100) return { ok: false, message: "会社（屋号）の名前を100文字までで入れてください。" };
  const representative = text(input.representative) || null;
  if (representative && representative.length > 100) return { ok: false, message: "代表者は100文字までです。" };
  const postalRaw = text(input.postalCode).replace(/[ー－−]/g, "-");
  const postalCode = postalRaw === "" ? null : /^\d{7}$/.test(postalRaw) ? `${postalRaw.slice(0, 3)}-${postalRaw.slice(3)}` : postalRaw;
  if (postalCode && !/^\d{3}-\d{4}$/.test(postalCode)) return { ok: false, message: "郵便番号は 123-4567 の形で入れてください。" };
  const address = text(input.address) || null;
  if (address && address.length > 200) return { ok: false, message: "住所は200文字までです。" };
  const phone = text(input.phone).replace(/[ー－−]/g, "-") || null;
  if (phone && !/^\d{2,5}-\d{1,4}-\d{3,4}$/.test(phone)) return { ok: false, message: "電話番号は 03-1234-5678 の形で入れてください。" };
  const email = text(input.email).toLowerCase() || null;
  if (email && (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(email) || email.length > 200)) return { ok: false, message: "メールアドレスの形がちがいます。" };
  const reg = text(input.invoiceRegNo).toUpperCase().replace(/[-\s]/g, "") || null;
  if (reg && !/^T\d{13}$/.test(reg)) return { ok: false, message: "インボイスの登録番号は T と13桁の数字です（登録していなければ空のまま）。" };
  const bankAccount = text(input.bankAccount) || null;
  if (bankAccount && bankAccount.length > 200) return { ok: false, message: "振込先は200文字までです。" };
  const days = Number(text(input.paymentTermsDays) || "30");
  if (!Number.isInteger(days) || days < 0 || days > 120) return { ok: false, message: "支払期限（請求日から何日）は0〜120で入れてください。" };
  return { ok: true, value: { name, representative, postalCode, address, phone, email, invoiceRegNo: reg, bankAccount, paymentTermsDays: days } };
}

/** YYYY-MM-DD に日数を足す */
export function addDaysYmd(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export type SaleDocItem = { name: string; modelNo: string; serialNo: string | null; price: number };
export type SaleDocLine = { name: string; modelNo: string; qty: number; unitPrice: number; amount: number; serials: string[] };

/** 書類の明細：同じ型番・同じ値段の部品を1行にまとめる（値段は部品ごとの原価なので、同じ型番でもちがうことがある） */
export function saleDocLines(items: SaleDocItem[]): SaleDocLine[] {
  const lines: SaleDocLine[] = [];
  for (const i of items) {
    const hit = lines.find((l) => l.modelNo === i.modelNo && l.name === i.name && l.unitPrice === i.price);
    if (hit) {
      hit.qty += 1;
      hit.amount += i.price;
      if (i.serialNo) hit.serials.push(i.serialNo);
    } else {
      lines.push({ name: i.name, modelNo: i.modelNo, qty: 1, unitPrice: i.price, amount: i.price, serials: i.serialNo ? [i.serialNo] : [] });
    }
  }
  return lines;
}

/** 書類の番号（販売の番号から決める。同じ販売なら何度刷っても同じ） */
export function saleDocNo(saleId: number): string {
  return `PS-${String(saleId).padStart(6, "0")}`;
}

/** CSV の1つの値（カンマ・改行・ダブルクオートを含めば囲む。表計算で式にならないよう、= + - @ で始まる値は ' を付ける） */
function csvCell(v: string | number | null): string {
  let s = v === null ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const SALE_CSV_HEADER = ["書類番号", "販売日", "品名", "メーカー型番", "JAN", "シリアル", "単価（税抜）", "税率"];

/** 取引先の ZERO-BIT に入れる CSV（部品1個＝1行。先頭に BOM を付けて Excel でも文字化けしない） */
export function saleCsv(
  docNo: string,
  soldOn: string,
  items: { name: string; modelNo: string; janCode: string | null; serialNo: string | null; price: number }[],
): string {
  const rows = [SALE_CSV_HEADER, ...items.map((i) => [docNo, soldOn, i.name, i.modelNo, i.janCode, i.serialNo, i.price, "10%"])];
  return `﻿${rows.map((r) => r.map((c) => csvCell(c as string | number | null)).join(",")).join("\r\n")}\r\n`;
}
