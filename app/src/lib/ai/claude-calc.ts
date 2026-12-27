// Claude API の呼び方（仕様書 7章、CLAUDE.md ルール3）。DB・通信を使わないので、そのままテストできる。
//   ・Claude に送るのは、個人情報を含まない分析・計画・改善案だけ。それでも送る前に必ず伏せ字の確認を通す
//   ・伏せ字にしても個人情報らしいものが残れば送らない
//   ・モデルは版まで固定する（Claude API のモデル ID はどれも固定の版）
import { createHash } from "node:crypto";

/** 使うモデル（固定の版）。変えるときは、ここと記録（core.ai_calls.model）で分かるようにする */
export const CLAUDE_MODEL = "claude-sonnet-5-5";
export const CLAUDE_API = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2023-06-01";

const MASKS: { re: RegExp; to: string }[] = [
  { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, to: "［メール］" },
  { re: /〒\s*\d{3}-?\d{4}|\b\d{3}-\d{4}\b(?!-)/g, to: "［郵便番号］" },
  { re: /\b0\d{1,4}-\d{1,4}-\d{3,4}\b|\b0[789]0\d{8}\b/g, to: "［電話］" },
  { re: /\b\d{3}-\d{7}-\d{7}\b/g, to: "［注文番号］" },
  { re: /\b(?:\d[ -]?){13,16}\b/g, to: "［番号］" },
  { re: /(東京都|北海道|(?:京都|大阪)府|.{2,3}県)[^\s、。,]{1,10}?(市|区|町|村)[^\s、。,]{0,20}/g, to: "［住所］" },
  // 「お名前：山田 太郎」のように、様が付かない名前の欄（行の終わりまで）
  { re: /^([ \t■□◆◇●・*【\[<]*(?:お名前|氏名|ご氏名|ご注文者名?|お届け先名?|宛名|受取人)[ \t】\]>]*:[ \t]*)[^\s［][^\n]*/gm, to: "$1［名前］" },
  // 「山田 太郎 様」のように、姓・名・様の間が空いているものも、まとめて伏せる（前の行や金額は巻き込まない）
  { re: /(?:(?<=^|[\s、。,:「」()（）［］])[^\s\d、。,:「」()（）［］]{1,10}[ \t]+)?[^\s、。,:「」()（）［］]{1,10}(?<!仕|同|模)[ \t]*様(?!々)/g, to: "［名前］様" },
];

/** 個人情報らしいもの（伏せ字にしたあとに残っていたら送らない） */
export function looksPersonal(s: string): boolean {
  return (
    /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(s) ||
    /〒\s*\d|\b\d{3}-\d{4}\b/.test(s) ||
    /\b0\d{1,4}-\d{1,4}-\d{3,4}\b|\b0[789]0\d{8}\b/.test(s) ||
    /(?<!［名前］)(?<![仕同模])様(?!々)/.test(s)
  );
}

/** 伏せ字にする。masked：何か伏せたか。safe：伏せたあとに個人情報らしいものが残っていないか（false なら送らない） */
export function maskForClaude(text: string): { text: string; masked: boolean; safe: boolean } {
  let out = text.normalize("NFKC");
  for (const m of MASKS) out = out.replace(m.re, m.to);
  return { text: out, masked: out !== text.normalize("NFKC"), safe: !looksPersonal(out) };
}

export function sha256(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

export function claudeRequestBody(system: string, user: string, maxTokens: number) {
  return { model: CLAUDE_MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content: user }] };
}

/** 返事から文字と出力のトークン数を取り出す。形がちがえば null */
export function parseClaudeResponse(body: unknown): { text: string; outputTokens: number | null; model: string | null } | null {
  const b = (body && typeof body === "object" ? body : {}) as { content?: { type?: string; text?: string }[]; usage?: { output_tokens?: number }; model?: string };
  if (!Array.isArray(b.content)) return null;
  const text = b.content
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("");
  if (!text) return null;
  return { text, outputTokens: typeof b.usage?.output_tokens === "number" ? b.usage.output_tokens : null, model: typeof b.model === "string" ? b.model : null };
}

/** 答えの JSON を取り出す（```json … ``` で囲まれていてもよい） */
export function extractJson(text: string): unknown {
  const m = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const raw = (m ? m[1] : text).trim();
  const start = raw.search(/[[{]/);
  if (start < 0) return null;
  try {
    return JSON.parse(raw.slice(start));
  } catch {
    return null;
  }
}

/** 文の中の数字（全角・コンマ・%を問わず） */
export function numbersIn(s: string): string[] {
  return [...s.normalize("NFKC").replace(/(\d),(?=\d{3})/g, "$1").matchAll(/\d+(?:\.\d+)?/g)].map((m) => String(Number(m[0])));
}

/** AI の文に、入力にない数字が出ていないか（AI に計算させない：ルール5）。年・日付の数字も入力にあるものだけ */
export function numbersFromInput(note: string, input: string): boolean {
  const allowed = new Set(numbersIn(input));
  return numbersIn(note).every((n) => allowed.has(n));
}
