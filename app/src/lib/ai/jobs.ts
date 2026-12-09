// ローカルLLMの仕事の種類ごとの決まり（プロンプトの版・個人情報を含むか・入力の組み立て・結果の確かめ方）。
// プロンプトはコードの中で版を付けて持ち、使うときに core.prompts に同じ名前・版で残す（中身がちがえば止める）。
// 結果（result）には個人情報を入れない。種類ごとに決めた項目だけを残す。

import type { PoolClient } from "pg";
import {
  clipText,
  MAX_IMAGE_BYTES,
  parseDocumentReading,
  READ_DOCUMENT_FORMAT,
  READABLE_IMAGES,
} from "@/lib/ai/read-document-calc";
import { pdfText } from "@/lib/documents";
import { todayJst } from "@/lib/format";
import { loadFile } from "@/lib/storage";

export type Prompt = { name: string; version: number; body: string };

export type BuiltJob = {
  /** images：画像（base64）。画像を読めるモデルに渡す */
  messages: { role: "system" | "user"; content: string; images?: string[] }[];
  /** Ollama の format（JSON スキーマ）。形を縛る */
  format: Record<string, unknown>;
};

export type JobKind = {
  kind: string;
  prompt: Prompt;
  containsPii: boolean;
  /** 入力を組み立てる。読めない（元のデータがない・形式に対応していない）ときは理由を返す（その仕事は失敗にする） */
  build(c: PoolClient, job: { subjectType: string; subjectId: number }): Promise<BuiltJob | { error: string }>;
  /** 出力を確かめて、残す結果（個人情報なし）を返す。形がちがえば null */
  accept(c: PoolClient, job: { subjectType: string; subjectId: number }, output: unknown): Promise<Record<string, unknown> | null>;
};

// ---------- 動作確認（ping）：決まったダミーの問い合わせを分類させる ----------

const PING_CATEGORIES = ["delivery", "defect", "return", "other"] as const;

export const PING_PROMPT: Prompt = {
  name: "ping_classify",
  version: 1,
  body: [
    "あなたはパソコン販売店の問い合わせを分類する係です。",
    "問い合わせを読み、次のどれか1つに分類して JSON だけを返してください。",
    "delivery：配送・到着についての問い合わせ",
    "defect：故障・不具合",
    "return：返品・交換の希望",
    "other：そのほか",
  ].join("\n"),
};

/** 個人情報を含まない、作ったダミーの問い合わせ（答えは delivery） */
const PING_INPUT = "先週注文したパソコンがまだ届きません。いつごろ届くか教えてください。";

const ping: JobKind = {
  kind: "ping",
  prompt: PING_PROMPT,
  containsPii: false,
  async build() {
    return {
      messages: [
        { role: "system", content: PING_PROMPT.body },
        { role: "user", content: PING_INPUT },
      ],
      format: {
        type: "object",
        properties: { category: { type: "string", enum: [...PING_CATEGORIES] } },
        required: ["category"],
      },
    };
  },
  async accept(_c, _job, output) {
    const category = (output as { category?: unknown } | null)?.category;
    if (typeof category !== "string" || !(PING_CATEGORIES as readonly string[]).includes(category)) return null;
    return { category, expected: "delivery", correct: category === "delivery" };
  },
};

// ---------- 書類の読み取り：日付・取引先・金額・インボイス登録番号・種類 ----------

export const READ_DOCUMENT_PROMPT: Prompt = {
  name: "read_document",
  version: 1,
  body: [
    "あなたは会社の経理の係です。渡された書類（領収書・請求書・納品書など）に書いてある値を読み取り、JSON だけを返してください。",
    "kind：書類の種類。receipt（領収書・レシート）、invoice（請求書）、delivery_note（納品書）、quote（見積書）、warranty_card（保証書）、other（そのほか）",
    "issued_on：発行日（YYYY-MM-DD）。書いていなければ null",
    "counterparty：書類を出した会社・お店の名前（宛名ではない）。分からなければ null",
    "total_amount：税込の合計金額（円、整数）。書いてある合計をそのまま読み、自分で計算しない。分からなければ null",
    "invoice_reg_no：インボイスの登録番号（T と13桁の数字）。書いていなければ null",
    "推測で埋めず、書いていない値は null にしてください。",
  ].join("\n"),
};

const DOCUMENT_FIELDS = { issuedOn: "issued_on", counterparty: "counterparty", amount: "amount", invoiceRegNo: "invoice_reg_no" } as const;

const readDocument: JobKind = {
  kind: "read_document",
  prompt: READ_DOCUMENT_PROMPT,
  containsPii: true, // 宛名・住所などが入りうる（ローカルLLMだけで扱う）
  async build(c, job) {
    const r = await c.query<{ storage_uri: string; mime_type: string; review_status: string; byte_size: number }>(
      `SELECT storage_uri, mime_type, review_status, byte_size FROM core.documents WHERE id = $1`,
      [job.subjectId],
    );
    const d = r.rows[0];
    if (!d) return { error: "その書類はありません" };
    if (d.review_status === "done") return { error: "もう確認済みの書類です" };
    const system = { role: "system" as const, content: READ_DOCUMENT_PROMPT.body };
    if (d.mime_type === "application/pdf") {
      const text = clipText(await pdfText(await loadFile(d.storage_uri)));
      if (text.length < 20) return { error: "文字のない PDF（スキャンしたもの）は、まだ読めません" };
      return { messages: [system, { role: "user", content: `次の書類の文字を読んでください。\n---\n${text}` }], format: READ_DOCUMENT_FORMAT };
    }
    if (READABLE_IMAGES.includes(d.mime_type)) {
      if (d.byte_size > MAX_IMAGE_BYTES) return { error: "画像が大きすぎます（8MB まで）" };
      const bytes = await loadFile(d.storage_uri);
      return {
        messages: [system, { role: "user", content: "この画像の書類を読んでください。", images: [Buffer.from(bytes).toString("base64")] }],
        format: READ_DOCUMENT_FORMAT,
      };
    }
    return { error: "この形式のファイル（iPhone の HEIC など）は、まだ読めません" };
  },
  async accept(c, job, output) {
    const reading = parseDocumentReading(output, todayJst());
    if (!reading) return null;
    const r = await c.query<{ kind: string; issued_on: string | null; counterparty: string | null; amount: number | null; invoice_reg_no: string | null; review_status: string }>(
      `SELECT kind, issued_on, counterparty, amount, invoice_reg_no, review_status FROM core.documents WHERE id = $1 FOR UPDATE`,
      [job.subjectId],
    );
    const cur = r.rows[0];
    // 読んでいる間に人が確認済みにしたら、何も変えない
    if (!cur || cur.review_status === "done") return { filled: [], note: "確認済みだったので入れなかった" };
    // 空いている項目だけに入れる（人が入れた値は書き換えない）
    const filled: string[] = [];
    const values: Record<string, unknown> = {};
    const current: Record<string, unknown> = { issuedOn: cur.issued_on, counterparty: cur.counterparty, amount: cur.amount, invoiceRegNo: cur.invoice_reg_no };
    for (const [key, col] of Object.entries(DOCUMENT_FIELDS)) {
      const v = reading[key as keyof typeof DOCUMENT_FIELDS];
      if (v !== null && current[key] === null) {
        values[col] = v;
        filled.push(col);
      }
    }
    if (reading.kind && reading.kind !== "other" && (cur.kind === "other" || cur.kind === "photo")) {
      values.kind = reading.kind;
      filled.push("kind");
    }
    await c.query(
      `UPDATE core.documents
          SET kind = coalesce($2, kind), issued_on = coalesce($3::date, issued_on), counterparty = coalesce($4, counterparty),
              amount = coalesce($5::bigint, amount), invoice_reg_no = coalesce($6, invoice_reg_no),
              ai_read_at = now(), ai_fields = ARRAY(SELECT DISTINCT unnest(ai_fields || $7::text[]) ORDER BY 1)
        WHERE id = $1`,
      [job.subjectId, values.kind ?? null, values.issued_on ?? null, values.counterparty ?? null, values.amount ?? null, values.invoice_reg_no ?? null, filled],
    );
    // 結果には、どの項目を入れたかだけを残す（値は書類の画面で見る）
    return { filled };
  },
};

/** ゲートウェイが今扱える仕事（足すまでは列に残ったまま） */
export const JOB_KINDS: Record<string, JobKind> = { ping, read_document: readDocument };

export function supportedKinds(): string[] {
  return Object.keys(JOB_KINDS);
}
