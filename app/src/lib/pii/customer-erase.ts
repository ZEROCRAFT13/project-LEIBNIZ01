import "server-only";
import type { PoolClient } from "pg";
import { query, type Actor } from "@/lib/db";
import { todayJst } from "@/lib/format";
import { piiReady, withPiiActor } from "@/lib/pii/db";

// 製品登録とお問い合わせで預かった個人情報を消す（仕様書 F4・8章。お客様に見せる「個人情報の取り扱いについて」4 の約束）。
//   ・消すもの：メールアドレス、修理の返送先（名前・住所・電話）、ログイン、製品のページのお問い合わせの本文・件名・相手。元には戻せない
//     直販の注文のアドレスと、進み具合のページの鍵も消す（F16。リンクは開けなくなる。注文そのものは残す）
//   ・残すもの：お客様番号・登録・保証（どなたのものか分からない）。Gmail・Amazon の会話は、ここでは消さない
//   ・自動で消すのは、保証の終わり・最後の利用の遅いほうから、設定の月数が過ぎた人だけ。対応の途中の人と、保証の終わりが分からない人は残す

const SYSTEM = { kind: "system" } as const;
/** 1回に消す人数の上限（設定を間違えたときに、一度に全部消さない） */
const PER_RUN = 50;

/** 保管期間の過ぎたお客様 */
export async function expiredCustomers(today: string): Promise<number[]> {
  const [s] = await query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'customer_retention_months'`);
  const months = /^\d{1,3}$/.test(s?.v ?? "") ? Number(s!.v) : null;
  if (months === null || months < 1) return []; // 設定がおかしければ、消さない
  return withPiiActor(SYSTEM, async (c) =>
    (
      await c.query<{ id: number }>(
        `SELECT p.customer_id AS id FROM pii.customer_profiles p JOIN core.customers cu ON cu.id = p.customer_id
          CROSS JOIN LATERAL (
            SELECT max(w.warranty_end) AS until, coalesce(bool_or(w.warranty_end IS NULL), false) AS unknown
              FROM core.product_registrations r JOIN core.v_unit_warranty w ON w.unit_id = r.unit_id
             WHERE r.customer_id = p.customer_id AND r.verification <> 'failed') reg
          CROSS JOIN LATERAL (
            SELECT greatest(cu.created_at, p.privacy_agreed_at,
                     (SELECT max(greatest(o.ordered_at, o.shipped_at, oc.updated_at)) FROM pii.order_contacts oc JOIN core.orders o ON o.id = oc.order_id WHERE oc.customer_id = p.customer_id),
                     (SELECT max(s.created_at) FROM pii.customer_sessions s WHERE s.customer_id = p.customer_id),
                     (SELECT max(greatest(t.received_at, t.returned_at)) FROM core.repair_tickets t WHERE t.customer_id = p.customer_id),
                     (SELECT max(q.created_at) FROM core.registration_requests q WHERE q.customer_id = p.customer_id),
                     (SELECT max(greatest(cv.last_inbound_at, cv.last_outbound_at)) FROM core.conversations cv WHERE cv.customer_id = p.customer_id)) AS at) used
          WHERE (p.privacy_agreed_at IS NOT NULL OR EXISTS (SELECT 1 FROM pii.order_contacts oc WHERE oc.customer_id = p.customer_id)) AND cu.erased_at IS NULL AND NOT reg.unknown
            AND greatest(reg.until, (used.at AT TIME ZONE 'Asia/Tokyo')::date) + make_interval(months => $2) < $1::date
            AND NOT EXISTS (SELECT 1 FROM pii.order_contacts oc JOIN core.orders o ON o.id = oc.order_id WHERE oc.customer_id = p.customer_id AND o.status = 'open')
            AND NOT EXISTS (SELECT 1 FROM core.registration_requests q WHERE q.customer_id = p.customer_id AND q.status = 'open')
            AND NOT EXISTS (SELECT 1 FROM core.conversations cv WHERE cv.customer_id = p.customer_id AND cv.status = 'needs_reply')
            AND NOT EXISTS (SELECT 1 FROM core.repair_tickets t WHERE t.customer_id = p.customer_id AND t.status NOT IN ('returned', 'cancelled'))
          ORDER BY p.customer_id LIMIT ${PER_RUN}`,
        [today, months],
      )
    ).rows.map((r) => Number(r.id)),
  );
}

async function erase(c: PoolClient, customerId: number): Promise<boolean> {
  const r = await c.query(`UPDATE core.customers SET erased_at = now() WHERE id = $1 AND erased_at IS NULL`, [customerId]);
  if (r.rowCount !== 1) return false;
  const page = `SELECT id FROM core.conversations WHERE channel = 'page' AND customer_id = $1`;
  await c.query(`UPDATE core.messages SET status = 'discarded' WHERE conversation_id IN (${page}) AND direction = 'out' AND status = 'draft'`, [customerId]);
  await c.query(`DELETE FROM pii.message_bodies WHERE message_id IN (SELECT id FROM core.messages WHERE conversation_id IN (${page}))`, [customerId]);
  await c.query(`DELETE FROM pii.conversation_headers WHERE conversation_id IN (${page})`, [customerId]);
  await c.query(`UPDATE core.conversations SET status = 'closed', reply_due_at = NULL WHERE channel = 'page' AND customer_id = $1 AND status IN ('needs_reply', 'waiting_customer')`, [customerId]);
  await c.query(`DELETE FROM pii.order_contacts WHERE customer_id = $1`, [customerId]);
  await c.query(`DELETE FROM pii.customer_sessions WHERE customer_id = $1`, [customerId]);
  await c.query(`DELETE FROM pii.customer_codes WHERE email_hash = (SELECT email_hash FROM pii.customer_profiles WHERE customer_id = $1)`, [customerId]);
  await c.query(`DELETE FROM pii.customer_profiles WHERE customer_id = $1`, [customerId]);
  return true;
}

/** 1人分を消す。もう消してあれば false */
export async function eraseCustomer(actor: Actor, customerId: number): Promise<boolean> {
  return withPiiActor(actor, (c) => erase(c, customerId));
}

/** 製品のページの会話から、そのお客様の個人情報を消す（お客様から頼まれたとき。画面では代表・管理だけが押せる） */
export async function eraseCustomerOf(actor: Actor, conversationId: number): Promise<{ ok: boolean; message: string }> {
  if (!Number.isSafeInteger(conversationId) || conversationId <= 0) return { ok: false, message: "会話が見つかりません。" };
  const [cv] = await query<{ id: number }>(`SELECT customer_id AS id FROM core.conversations WHERE id = $1 AND channel = 'page'`, [conversationId]);
  if (!cv) return { ok: false, message: "会話が見つかりません。" };
  const [open] = await query(`SELECT 1 FROM core.repair_tickets WHERE customer_id = $1 AND status NOT IN ('returned', 'cancelled')`, [cv.id]);
  if (open) return { ok: false, message: "このお客様の修理が進んでいます。返送か取り消しが終わってから消してください。" };
  const live = await withPiiActor(actor, (c) => c.query(`SELECT 1 FROM pii.order_contacts oc JOIN core.orders o ON o.id = oc.order_id WHERE oc.customer_id = $1 AND o.status = 'open'`, [cv.id]));
  if (live.rowCount) return { ok: false, message: "このお客様の直販の注文が進んでいます。発送か取り消しが終わってから消してください。" };
  return (await eraseCustomer(actor, Number(cv.id))) ? { ok: true, message: "消しました。" } : { ok: false, message: "もう消してあります。" };
}

/** 毎日1回：保管期間の過ぎた人の個人情報と、古い確認コードを消す。返すのは人数だけ */
export async function eraseExpiredCustomers(today: string = todayJst()): Promise<number> {
  if (!piiReady()) return 0;
  await withPiiActor(SYSTEM, (c) => c.query(`DELETE FROM pii.customer_codes WHERE created_at < now() - interval '7 days'`));
  let n = 0;
  for (const id of await expiredCustomers(today)) if (await eraseCustomer(SYSTEM, id)) n += 1;
  return n;
}
