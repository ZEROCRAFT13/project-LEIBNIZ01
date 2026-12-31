import "server-only";
import { query, withActor } from "@/lib/db";
import { parseCompanyProfile, type CompanyProfile } from "@/lib/company-calc";

// 自社の情報（納品書・請求書に載せる）。変えた記録は監査ログに残る（0050）。

export async function getCompanyProfile(): Promise<(CompanyProfile & { updatedAt: Date }) | null> {
  const [r] = await query<CompanyProfile & { updatedAt: Date }>(
    `SELECT name, representative, postal_code AS "postalCode", address, phone, email, invoice_reg_no AS "invoiceRegNo",
            bank_account AS "bankAccount", payment_terms_days AS "paymentTermsDays", updated_at AS "updatedAt"
       FROM core.company_profile WHERE id = 1`,
  );
  return r ?? null;
}

export async function saveCompanyProfile(actorId: number, input: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
  const p = parseCompanyProfile(input);
  if (!p.ok) return p;
  const v = p.value;
  await withActor({ kind: "user", userId: actorId }, (c) =>
    c.query(
      `INSERT INTO core.company_profile (id, name, postal_code, address, phone, email, invoice_reg_no, bank_account, payment_terms_days, updated_by, representative)
       VALUES (1, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET name = $1, postal_code = $2, address = $3, phone = $4, email = $5, invoice_reg_no = $6,
              bank_account = $7, payment_terms_days = $8, updated_by = $9, representative = $10, updated_at = now()`,
      [v.name, v.postalCode, v.address, v.phone, v.email, v.invoiceRegNo, v.bankAccount, v.paymentTermsDays, actorId, v.representative],
    ),
  );
  return { ok: true, message: "保存しました。" };
}
