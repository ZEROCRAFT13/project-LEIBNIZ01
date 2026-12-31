// 製品のページからのお問い合わせの、形の確かめと文面（DB・通信なし）
import { normalizeReplyBody } from "@/lib/pii/reply-calc";

export const INQUIRY_LIMITS = { chars: 2000, perDay: 20 } as const;
export const INQUIRY_SUBJECT = "製品のページからのお問い合わせ";
export const ORDER_INQUIRY_SUBJECT = "ご注文のページからのお問い合わせ";

/** お客様の書いた文。空・長すぎ・制御文字だけなら null */
export function parseInquiry(raw: unknown): string | null {
  const t = normalizeReplyBody(typeof raw === "string" ? raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "") : raw);
  return t && t.trim() !== "" && t.length <= INQUIRY_LIMITS.chars ? t : null;
}

/** 返信があることだけを知らせるメール（本文は入れない。人が「承認して送る」を押したときだけ送る） */
export function noticeMail(brand: string, url: string, page: "製品のページ" | "ご注文のページ" = "製品のページ"): { subject: string; body: string } {
  return {
    subject: `【${brand}】お問い合わせに返信しました`,
    body: [
      "お問い合わせいただき、ありがとうございます。",
      `${brand} の${page}に、返信を書きました。次のページを開いて、ご確認ください。`,
      "",
      url,
      "",
      "続きのご質問も、同じページからお送りください。このメールに返信していただいても、お答えできないことがあります。",
      "お心当たりがない場合は、このメールを破棄してください。",
    ].join("\n"),
  };
}
