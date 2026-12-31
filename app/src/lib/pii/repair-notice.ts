import "server-only";
import { customerBrandName } from "@/lib/brand";
import { query, type Actor } from "@/lib/db";
import { isPlaceholderUrl, labelUrl } from "@/lib/label-calc";
import { decryptPii } from "@/lib/pii/crypto";
import { mailToCustomer, type MailDeps } from "@/lib/pii/customer-mail";
import { piiKeys, piiQuery, piiReady } from "@/lib/pii/db";
import { customerStatus, repairNotice, type RepairState } from "@/lib/repair-calc";

/**
 * 修理の状況が変わったことを、定型文のメールで知らせる。
 * 送るのは、人が「お客様にメールで知らせる」に印を付けて状態を進めたときだけ（ルール4）。金額・住所・送り状番号は入れない
 */
export async function sendRepairNotice(actor: Actor, ticketId: number, deps: MailDeps, publicUrl: string | undefined = process.env.ZB_PUBLIC_URL): Promise<boolean> {
  if (actor.kind !== "user" || !piiReady() || isPlaceholderUrl(publicUrl)) return false;
  const [t] = await query<RepairState & { mgmtNo: string; customerId: number | null }>(
    `SELECT t.status, t.coverage, t.estimate_approved_at IS NOT NULL AS approved, t.estimate_declined_at IS NOT NULL AS declined, t.payment_confirmed_at IS NOT NULL AS paid,
            u.mgmt_no AS "mgmtNo", t.customer_id AS "customerId"
       FROM core.repair_tickets t JOIN core.units u ON u.id = t.unit_id WHERE t.id = $1`,
    [ticketId],
  );
  if (!t?.customerId) return false;
  const [p] = await piiQuery<{ email: Buffer | null }>(`SELECT email_enc AS email FROM pii.customer_profiles WHERE customer_id = $1`, [t.customerId]);
  const to = decryptPii(piiKeys(), p?.email);
  return to !== null && (await mailToCustomer(actor, deps, to, repairNotice(customerBrandName(), labelUrl(publicUrl, t.mgmtNo), customerStatus(t).title)));
}
