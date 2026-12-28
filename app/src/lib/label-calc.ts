// 管理番号シール（PT-P700・24mm か 18mm のテープ）の中身と大きさ。DBを使わないので、そのままテストできる。

import { isMgmtNo, normalizeSearch } from "@/lib/codes";

/** テープの幅ごとの、印刷できる高さ（mm）と点の数。PT-P700 は 180dpi で、18mm テープでは 112点（15.8mm）まで印刷できる */
export const TAPES = { 24: { tape: 24, printable: 18, dots: 128 }, 18: { tape: 18, printable: 15.8, dots: 112 } } as const;
export type TapeWidth = keyof typeof TAPES;
const DOT_MM = 25.4 / 180;

/**
 * QR の1辺（mm）。24mm テープは、印刷できる高さいっぱい。
 * 18mm テープは、いっぱいに広げると1マスが 3.4点になり、マスの幅がそろわず、上下の余白も足りない。
 * 1マスをちょうど整数の点にして、読みやすさをとる（modules … QR の1辺のマスの数）
 */
export function qrSizeMm(width: TapeWidth, modules: number): number {
  const tape = TAPES[width];
  if (width === 24) return tape.printable;
  return Math.floor(tape.dots / modules) * modules * DOT_MM;
}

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

/** 印刷画面の URL の値（?u=ZB-…&u=ZB-…&set=both&tape=24）を確かめる。おかしな番号は捨て、同じ番号は1つにする */
export function parseLabelRequest(raw: { u?: string | string[]; set?: string | string[]; tape?: string | string[] }): {
  mgmtNos: string[];
  set: LabelSet;
  tape: TapeWidth;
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
  const t = Array.isArray(raw.tape) ? raw.tape[0] : raw.tape;
  return { mgmtNos, set: s === "body" || s === "box" ? s : "both", tape: t === "18" ? 18 : 24 };
}
