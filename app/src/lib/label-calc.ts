// 管理番号シール（PT-P700・24mm テープ）の中身と大きさ。DBを使わないので、そのままテストできる。

import { isMgmtNo, normalizeSearch } from "@/lib/codes";

/** テープの幅ごとの、印刷できる高さ（mm）。PT-P700 は 24mm テープで高さ 18mm まで印刷できる */
export const TAPES = { 24: { tape: 24, printable: 18 } } as const;
export type TapeWidth = keyof typeof TAPES;

/** シール1枚の長さ（mm）。QR（印刷できる高さの正方形）＋文字の分 */
export const LABEL_LENGTH_MM = 62;

/** 1回に刷れる個体の数 */
export const MAX_UNITS = 50;

/** シールの種類。本体用は製品シリアル入り、箱用は管理番号だけ（箱の外は、配送中に誰でも見られるため） */
export type LabelKind = "body" | "box";
/** 1個体あたりに刷るもの（本体と箱で2枚がふつう） */
export const LABEL_SETS = { both: ["body", "box"], body: ["body"], box: ["box"] } as const satisfies Record<string, readonly LabelKind[]>;
export type LabelSet = keyof typeof LABEL_SETS;

/** 開発中・URL を決める前の仮の URL（本物のシールを刷る前に ZB_PUBLIC_URL を決める） */
export const PLACEHOLDER_PUBLIC_URL = "https://zerobit.example";

/**
 * QR に入れる URL（お客様が読むと製品登録の画面が開く。組立の読み取りでは管理番号として扱う）。
 * 製品シリアルは # の後ろに置く。この部分はブラウザがサーバーに送らないので、アクセスの記録に残らない
 */
export function labelUrl(publicUrl: string | undefined, mgmtNo: string, productSerial?: string): string {
  const base = (publicUrl?.trim() || PLACEHOLDER_PUBLIC_URL).replace(/\/+$/, "");
  return `${base}/r/${mgmtNo}${productSerial ? `#k=${productSerial}` : ""}`;
}

/** 製品シリアルを読みやすく4文字ずつに区切る（例 7KQ2-M9XH-4RTA） */
export function formatProductSerial(serial: string): string {
  return serial.replace(/(.{4})(?=.)/g, "$1-");
}

export function isPlaceholderUrl(publicUrl: string | undefined): boolean {
  return !publicUrl?.trim() || publicUrl.includes("example");
}

/** 印刷画面の URL の値（?u=ZB-…&u=ZB-…&set=both）を確かめる。おかしな番号は捨て、同じ番号は1つにする */
export function parseLabelRequest(raw: { u?: string | string[]; set?: string | string[] }): {
  mgmtNos: string[];
  set: LabelSet;
} {
  const list = Array.isArray(raw.u) ? raw.u : raw.u ? [raw.u] : [];
  const mgmtNos = [
    ...new Set(
      list
        .flatMap((v) => v.split(","))
        .map((v) => normalizeSearch(v))
        .filter(isMgmtNo),
    ),
  ].slice(0, MAX_UNITS);
  const s = Array.isArray(raw.set) ? raw.set[0] : raw.set;
  return { mgmtNos, set: s === "body" || s === "box" ? s : "both" };
}
