// Gmail API のメール（format=full）から本文の文字を取り出す。DB を使わないので、そのままテストできる。
//   ・text/plain があればそれを、なければ text/html を文字にして使う。添付ファイルは見ない
//   ・日本のショップのメールは ISO-2022-JP や Shift_JIS のことがある。書いてある charset と中身がちがうこともあるので、中身も見て決める
//   ・本文は呼ぶ側で読み取りに使うだけで、保存もログもしない（宛名・住所が入るため）

export type GmailPart = {
  mimeType?: string;
  filename?: string;
  headers?: { name?: string; value?: string }[];
  body?: { data?: string; size?: number; attachmentId?: string };
  parts?: GmailPart[];
};

function header(p: GmailPart, name: string): string {
  return p.headers?.find((h) => h.name?.toLowerCase() === name)?.value ?? "";
}

function charsetOf(p: GmailPart): string {
  const m = /charset\s*=\s*"?([^";\s]+)"?/i.exec(header(p, "content-type"));
  return (m?.[1] ?? "utf-8").toLowerCase();
}

/** TextDecoder が知らない、日本のメールでよく使う文字コードの別名 */
const CHARSET_ALIASES: Record<string, string> = {
  cp932: "shift_jis",
  ms932: "shift_jis",
  "x-sjis-cp932": "shift_jis",
  cp50220: "iso-2022-jp",
  cp50221: "iso-2022-jp",
  "iso-2022-jp-ms": "iso-2022-jp",
  "iso-2022-jp-1": "iso-2022-jp",
  "eucjp-ms": "euc-jp",
  cp51932: "euc-jp",
};

/**
 * base64url の本文を文字にする。中身が UTF-8 として正しければ、書いてある文字コードが何でも UTF-8 で読む
 * （ほかの文字コードの日本語が、たまたま UTF-8 として正しくなることはほとんどない）。
 * そうでなければ書いてある文字コードで、知らない文字コードなら UTF-8 で読む
 */
export function decodeBody(data: string, charset: string): string {
  const bytes = Buffer.from(data, "base64url");
  // ISO-2022-JP は ASCII の範囲だけで日本語を書くので、切り替えの記号（ESC $）で見分ける
  if (bytes.includes("\x1b$")) return new TextDecoder("iso-2022-jp").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // UTF-8 ではない
  }
  try {
    return new TextDecoder(CHARSET_ALIASES[charset] ?? charset, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", yen: "¥", copy: "©" };

/** HTML を、行の区切りを残した文字にする（表のセルは空白で区切る） */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section|article)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m)
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function leaves(p: GmailPart, out: GmailPart[] = []): GmailPart[] {
  if (p.parts && p.parts.length > 0) for (const c of p.parts) leaves(c, out);
  else out.push(p);
  return out;
}

/** 本文なのに中身が別になっている部分（大きいメール）。中身は attachmentId で取りに行く。添付ファイルは入れない */
export function detachedTextParts(payload: GmailPart): GmailPart[] {
  return leaves(payload).filter((p) => !p.filename && /^text\/(plain|html)$/i.test(p.mimeType ?? "") && !p.body?.data && p.body?.attachmentId);
}

/** メールの本文の文字。text/plain、text/html の順（ないものは入れない） */
export function mailTexts(payload: GmailPart): string[] {
  const parts = leaves(payload).filter((p) => !p.filename && p.body?.data);
  const plain = parts.find((p) => p.mimeType?.toLowerCase() === "text/plain");
  const html = parts.find((p) => p.mimeType?.toLowerCase() === "text/html");
  return [
    ...(plain ? [decodeBody(plain.body!.data!, charsetOf(plain))] : []),
    ...(html ? [htmlToText(decodeBody(html.body!.data!, charsetOf(html)))] : []),
  ];
}

/** メールの本文の文字（text/plain があればそれ）。本文がなければ null */
export function extractMailText(payload: GmailPart): string | null {
  return mailTexts(payload)[0] ?? null;
}
