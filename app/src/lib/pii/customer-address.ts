import "server-only";
import { query } from "@/lib/db";
import { parseReturnAddress, type ReturnAddress } from "@/lib/pii/customer-address-calc";
import { decryptPii, encryptPii } from "@/lib/pii/crypto";
import { piiKeys, piiQuery, piiReady, withPiiActor } from "@/lib/pii/db";

// 修理した製品の返送先（仕様書 F4）。
//   ・聞くのは、人が修理の受付を認めてから、返送するまでのあいだだけ
//   ・customer_profiles に暗号化して置く。保管期間が過ぎたら、メールアドレスと一緒に消える（customer-erase）
//   ・customerId は本人確認の済んだログインから、呼ぶ側で決めて渡す

const SYSTEM = { kind: "system" } as const;
const OPEN = `('awaiting_arrival', 'diagnosing', 'awaiting_reply', 'waiting_parts', 'repairing', 'inspecting')`;

export async function saveReturnAddress(customerId: number, unitId: number, raw: unknown): Promise<{ ok: boolean; message: string }> {
  const p = parseReturnAddress(raw);
  if (!p.ok) return p;
  const [t] = await query(`SELECT 1 FROM core.repair_tickets WHERE customer_id = $1 AND unit_id = $2 AND status IN ${OPEN}`, [customerId, unitId]);
  if (!t) return { ok: false, message: "いまは返送先を変えられません。ページを開き直してください。" };
  const keys = piiKeys();
  const a = p.value;
  const r = await withPiiActor(SYSTEM, (c) =>
    c.query(`UPDATE pii.customer_profiles SET name_enc = $2, postal_code_enc = $3, address_enc = $4, phone_enc = $5 WHERE customer_id = $1`, [
      customerId,
      ...[a.name, a.postalCode, a.address, a.phone].map((v) => encryptPii(keys, v)),
    ]),
  );
  return r.rowCount === 1 ? { ok: true, message: "返送先を受けました。" } : { ok: false, message: "返送先を保存できませんでした。ページを開き直してください。" };
}

/** 返送先（まだの人は入らない） */
export async function returnAddresses(customerIds: number[]): Promise<Map<number, ReturnAddress>> {
  if (customerIds.length === 0 || !piiReady()) return new Map();
  const keys = piiKeys();
  const rows = await piiQuery<{ id: number; name: Buffer; postal: Buffer; address: Buffer; phone: Buffer }>(
    `SELECT customer_id AS id, name_enc AS name, postal_code_enc AS postal, address_enc AS address, phone_enc AS phone FROM pii.customer_profiles
      WHERE customer_id = ANY($1) AND name_enc IS NOT NULL AND postal_code_enc IS NOT NULL AND address_enc IS NOT NULL AND phone_enc IS NOT NULL`,
    [customerIds],
  );
  const d = (b: Buffer) => decryptPii(keys, b) ?? "";
  return new Map(rows.map((r) => [Number(r.id), { name: d(r.name), postalCode: d(r.postal), address: d(r.address), phone: d(r.phone) }]));
}
