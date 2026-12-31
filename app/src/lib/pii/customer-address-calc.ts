// 返送先の形の確かめ（DB・通信なし）

export type ReturnAddress = { name: string; postalCode: string; address: string; phone: string };

const line = (v: unknown, max: number) => {
  const t = typeof v === "string" ? v.normalize("NFC").replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim() : "";
  return t && t.length <= max ? t : null;
};
const digits = (v: unknown) => (typeof v === "string" ? v.normalize("NFKC").replace(/[^0-9]/g, "") : "");

export function parseReturnAddress(raw: unknown): { ok: true; value: ReturnAddress } | { ok: false; message: string } {
  const r = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const name = line(r.name, 100);
  const address = line(r.address, 300);
  const postal = digits(r.postalCode);
  const phone = digits(r.phone);
  if (!name) return { ok: false, message: "お名前を入れてください。" };
  if (!/^\d{7}$/.test(postal)) return { ok: false, message: "郵便番号は、7桁の数字で入れてください。" };
  if (!address) return { ok: false, message: "ご住所を、建物名と部屋番号まで入れてください。" };
  if (!/^0\d{9,10}$/.test(phone)) return { ok: false, message: "お電話番号は、0から始まる10桁か11桁の数字で入れてください。" };
  return { ok: true, value: { name, postalCode: `${postal.slice(0, 3)}-${postal.slice(3)}`, address, phone } };
}
