import "server-only";
import type { PoolClient } from "pg";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { amazonOrderNos, isFbaSaleNotice } from "@/lib/order-mail";

// 自社が Amazon で売った注文の知らせを、仕入れにしないための見分けと片付け（仕様書 F3）。
// 仕入れの Amazon のメールと同じ形の注文番号・追跡番号が入っているので、番号の形では見分けられない。

export const OWN_SALE_DETAIL = "自社が Amazon で売った注文の知らせなので、仕入れとして読まない";
const OWN_SALE_TODO = "gmail:own-sale-purchases";

/** 自社が Amazon で売った注文の知らせか：FBA の発送の知らせの文があるか、書いてある注文番号がすべて自社の販売の注文 */
export async function isOwnSaleMail(c: Pick<PoolClient, "query">, text: string): Promise<boolean> {
  if (isFbaSaleNotice(text)) return true;
  const nos = amazonOrderNos(text);
  if (nos.length === 0) return false;
  const r = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.orders WHERE channel = 'amazon' AND external_order_no = ANY($1)`, [nos]);
  return r.rows[0].n === nos.length;
}

/**
 * 前に仕入れのメールとして読んだものを片付ける：待っている発送の知らせは飛ばし、確定待ちの下書きは捨てる。
 * もう仕入れになっているものは、在庫とお金に関わるので自動では消さず、ToDo（代表）で知らせる
 */
export async function clearOwnSaleMail(c: PoolClient, messageId: string, reader: number): Promise<void> {
  const ref = `gmail:${messageId}`;
  await c.query(`UPDATE core.purchase_mail_events SET status = 'skipped', note = $2 WHERE message_id = $1 AND status = 'waiting'`, [messageId, OWN_SALE_DETAIL]);
  await c.query(`UPDATE core.purchase_drafts SET status = 'discarded', auto_note = $2 WHERE status = 'open' AND (source_ref = $1 OR source_ref LIKE $1 || '#%')`, [
    ref,
    OWN_SALE_DETAIL,
  ]);
  await c.query(`UPDATE core.gmail_messages SET result = 'not_order', draft_id = NULL, detail = $2, reader = greatest(reader, $3) WHERE message_id = $1`, [
    messageId,
    OWN_SALE_DETAIL,
    reader,
  ]);
  const made = await c.query<{ id: string }>(
    `SELECT DISTINCT p.id FROM core.purchases p JOIN core.purchase_drafts d ON d.purchase_id = p.id
      WHERE p.status <> 'cancelled' AND (d.source_ref = $1 OR d.source_ref LIKE $1 || '#%') ORDER BY p.id`,
    [ref],
  );
  for (const p of made.rows) {
    await notifyOnce(
      c,
      `${OWN_SALE_TODO}:${p.id}`,
      `自社の販売が仕入れになっているかもしれません（仕入れ ${p.id}）`,
      `自社が Amazon で売った注文の知らせから、仕入れができていました。まちがいなら、仕入れの画面で取り消してください：/purchases/${p.id}`,
      "ceo",
    );
  }
}
