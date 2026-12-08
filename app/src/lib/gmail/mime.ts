// Gmail API のメール（format=full）から本文の文字を取り出す。DB を使わないので、そのままテストできる。
//   ・text/plain があればそれを、なければ text/html を文字にして使う。添付ファイルは見ない
//   ・日本のショップのメールは ISO-2022-JP や Shift_JIS のことがあるので、Content-Type の charset で読む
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

/** base64url の本文を、その文字コードで読む。読めない文字コードなら UTF-8 で読む */
export function decodeBody(data: string, charset: string): string {
  const bytes = Buffer.from(data, "base64url");
  try {
    return new TextDecoder(charset, { fatal: false }).decode(bytes);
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

/** メールの本文の文字。本文がなければ null */
export function extractMailText(payload: GmailPart): string | null {
  const parts = leaves(payload).filter((p) => !p.filename && p.body?.data);
  const plain = parts.find((p) => p.mimeType?.toLowerCase() === "text/plain");
  if (plain) return decodeBody(plain.body!.data!, charsetOf(plain));
  const html = parts.find((p) => p.mimeType?.toLowerCase() === "text/html");
  if (html) return htmlToText(decodeBody(html.body!.data!, charsetOf(html)));
  return null;
}
