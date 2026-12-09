// ローカルLLMの仕事の種類ごとの決まり（プロンプトの版・個人情報を含むか・入力の組み立て・結果の確かめ方）。
// プロンプトはコードの中で版を付けて持ち、使うときに core.prompts に同じ名前・版で残す（中身がちがえば止める）。
// 結果（result）には個人情報を入れない。種類ごとに決めた項目だけを残す。

import type { PoolClient } from "pg";

export type Prompt = { name: string; version: number; body: string };

export type BuiltJob = {
  messages: { role: "system" | "user"; content: string }[];
  /** Ollama の format（JSON スキーマ）。形を縛る */
  format: Record<string, unknown>;
};

export type JobKind = {
  kind: string;
  prompt: Prompt;
  containsPii: boolean;
  /** 入力を組み立てる。元のデータがなくなっていたら null（その仕事は失敗にする） */
  build(c: PoolClient, job: { subjectType: string; subjectId: number }): Promise<BuiltJob | null>;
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

/** ゲートウェイが今扱える仕事（read_document などは、作ったらここに足す。足すまでは列に残ったまま） */
export const JOB_KINDS: Record<string, JobKind> = { ping };

export function supportedKinds(): string[] {
  return Object.keys(JOB_KINDS);
}
