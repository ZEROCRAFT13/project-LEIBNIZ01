// お客様の本人確認（メールの6桁の確認コード）の、文面と形の確かめ（DB・通信なし）

export const CODE_MINUTES = 10;
export const CODE_ATTEMPTS = 5;
export const SESSION_DAYS = 30;
/** 送りすぎを止める上限（同じアドレス・同じ個体・全体） */
export const SEND_LIMITS = { waitSeconds: 60, emailPerHour: 5, unitPerDay: 10, allPerHour: 100 } as const;

/** 入力されたアドレスをそろえる。送ってよい形でなければ null（改行や複数のあて先を入れさせない） */
export function parseCustomerEmail(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 254) return null;
  const s = raw.normalize("NFKC").trim().toLowerCase();
  return s.length <= 200 && /^[a-z0-9._%+-]{1,64}@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(s) ? s : null;
}

export function parseCode(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.normalize("NFKC").replace(/\s/g, "") : "";
  return /^\d{6}$/.test(s) ? s : null;
}

/** 確認コードのメール（代表が承認した定型文。お客様が頼んだときだけ、本人のアドレスに自動で送る） */
export function codeMail(brand: string, code: string, page: "製品ページ" | "ご注文のページ" = "製品ページ"): { subject: string; body: string } {
  return {
    subject: `【${brand}】確認コード`,
    body: [
      `${brand} の${page}で使う確認コードです。`,
      "",
      `確認コード：${code}`,
      "",
      `${CODE_MINUTES}分以内に、開いているページに入力してください。`,
      "このコードを、ほかの人に教えないでください。",
      "お心当たりがない場合は、このメールを破棄してください。",
    ].join("\n"),
  };
}
