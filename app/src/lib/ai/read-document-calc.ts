// 書類の読み取り（ローカルLLM）の決め方（DB を使わない）。
//   ・文字のある PDF は、取り出した文字だけを渡す（長ければ前と後ろを残して切る）。画像は画像のまま渡す
//   ・モデルには「書いてある値を読む」だけをさせ、計算はさせない（ルール5）
//   ・返ってきた値は形と範囲を確かめ、合わないものは捨てる（入れない）

import { findInvoiceRegNos } from "@/lib/document-calc";

export const MAX_TEXT_CHARS = 6000;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const READABLE_IMAGES = ["image/jpeg", "image/png", "image/webp"];

const AI_KINDS = ["receipt", "invoice", "delivery_note", "quote", "warranty_card", "other"] as const;

/** 長い文字は、前（日付・宛名・明細）と後ろ（合計・登録番号）を残して切る */
export function clipText(text: string, max = MAX_TEXT_CHARS): string {
  const t = text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (t.length <= max) return t;
  const head = Math.floor(max * 0.6);
  return `${t.slice(0, head)}\n…（途中を省略）…\n${t.slice(t.length - (max - head))}`;
}

/** Ollama に渡す答えの形（読めない項目は null） */
export const READ_DOCUMENT_FORMAT = {
  type: "object",
  properties: {
    kind: { type: "string", enum: [...AI_KINDS] },
    issued_on: { type: ["string", "null"] },
    counterparty: { type: ["string", "null"] },
    total_amount: { type: ["integer", "null"] },
    invoice_reg_no: { type: ["string", "null"] },
  },
  required: ["kind", "issued_on", "counterparty", "total_amount", "invoice_reg_no"],
} as const;

export type DocumentReading = {
  kind: (typeof AI_KINDS)[number] | null;
  issuedOn: string | null;
  counterparty: string | null;
  amount: number | null;
  invoiceRegNo: string | null;
};

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 読んだ値を確かめる。形がまったくちがえば null。項目ごとに、合わないものは null にする */
export function parseDocumentReading(output: unknown, today: string): DocumentReading | null {
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const o = output as Record<string, unknown>;
  const kind = typeof o.kind === "string" && (AI_KINDS as readonly string[]).includes(o.kind) ? (o.kind as DocumentReading["kind"]) : null;

  let issuedOn: string | null = null;
  const d = typeof o.issued_on === "string" ? o.issued_on.normalize("NFKC").trim().match(/^(\d{4})[-/年.](\d{1,2})[-/月.](\d{1,2})日?$/) : null;
  if (d) {
    const ymd = `${d[1]}-${d[2].padStart(2, "0")}-${d[3].padStart(2, "0")}`;
    const dt = new Date(`${ymd}T00:00:00Z`);
    if (!Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === ymd && ymd >= "2015-01-01" && ymd <= addDays(today, 1)) issuedOn = ymd;
  }

  const cp = typeof o.counterparty === "string" ? o.counterparty.normalize("NFKC").replace(/\s+/g, " ").trim() : "";
  const counterparty = cp.length >= 1 && cp.length <= 100 ? cp : null;

  const a = o.total_amount;
  const amount = typeof a === "number" && Number.isInteger(a) && a > 0 && a <= 100_000_000 ? a : null;

  const regs = typeof o.invoice_reg_no === "string" ? findInvoiceRegNos(o.invoice_reg_no) : [];
  const invoiceRegNo = regs.length === 1 ? regs[0] : null;

  return { kind, issuedOn, counterparty, amount, invoiceRegNo };
}
