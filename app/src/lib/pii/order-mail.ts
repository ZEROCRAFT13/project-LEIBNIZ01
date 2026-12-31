import "server-only";
import { customerBrandName } from "@/lib/brand";
import { query, withActor } from "@/lib/db";
import { ymd } from "@/lib/format";
import { getGmailConnection } from "@/lib/gmail/connection";
import { isPlaceholderUrl } from "@/lib/label-calc";
import { carrierLabel } from "@/lib/labels";
import { orderMail, orderMailLabel, type OrderMailKind } from "@/lib/order-mail-calc";
import { mailTextApproved } from "@/lib/order-notices";
import { orderPageUrl } from "@/lib/order-page-calc";
import { mailToCustomer, type MailDeps } from "@/lib/pii/customer-mail";
import { getOrderContact } from "@/lib/pii/order-contact";

// 直販のお客様へのメール（仕様書 F16）。人が「確定」「発送した」「お知らせを出す」「もう一度送る」を押したときだけ送る（ルール4）。
// 押した人が承認した人として core.order_mails に残る。アドレスと本文は、記録・ログ・エラーの文に出さない

type R = { ok: boolean; message: string };

/** メールを送れない理由（画面の案内にも使う）。送れるなら null */
export async function orderMailBlocker(orderId: number, publicUrl: string | undefined = process.env.ZB_PUBLIC_URL): Promise<string | null> {
  if (!(await mailTextApproved())) return "お客様へのメールの文面を、代表がまだ確かめていません（「直販の注文」の画面で確かめられます）";
  if (isPlaceholderUrl(publicUrl)) return "このシステムのアドレス（ZB_PUBLIC_URL）が設定されていません";
  if (!(await getGmailConnection())?.canSend) return "Gmail の送信がつながっていません";
  if (!(await getOrderContact(orderId))) return "お客様のメールアドレスが入っていません";
  return null;
}

export async function sendOrderMail(actorId: number, orderId: number, kind: OrderMailKind, deps: MailDeps, publicUrl: string | undefined = process.env.ZB_PUBLIC_URL): Promise<R> {
  const name = orderMailLabel[kind];
  const blocker = await orderMailBlocker(orderId, publicUrl);
  if (blocker) return { ok: false, message: `${name}のメールは送っていません：${blocker}。` };
  const [o] = await query<{ orderNo: string; status: string; orderedAt: Date; total: number; shipBy: string | null; carrier: string | null; items: { name: string; qty: number }[]; tracking: string[]; notice: string | null }>(
    `SELECT o.external_order_no AS "orderNo", o.status, o.ordered_at AS "orderedAt", o.total_amount AS total, o.ship_by::text AS "shipBy", o.carrier,
            (SELECT json_agg(json_build_object('name', k.name, 'qty', l.qty) ORDER BY l.id) FROM core.order_lines l JOIN core.skus k ON k.id = l.sku_id WHERE l.order_id = o.id) AS items,
            ARRAY(SELECT DISTINCT ou.tracking_no FROM core.order_units ou WHERE ou.order_id = o.id AND ou.unlinked_at IS NULL AND ou.tracking_no IS NOT NULL ORDER BY 1) AS tracking,
            (SELECT n.body FROM core.order_notices n WHERE n.order_id = o.id AND n.resolved_at IS NULL) AS notice
       FROM core.orders o WHERE o.id = $1 AND o.channel = 'direct' AND o.confirmed_at IS NOT NULL`,
    [orderId],
  );
  const fits = o && (kind === "confirmed" ? o.status === "open" : kind === "shipped" ? o.status === "shipped" : o.status === "open" && o.notice !== null);
  if (!fits) return { ok: false, message: `いまの注文の状態では、${name}のメールは送れません。` };
  const contact = (await getOrderContact(orderId))!;

  const actor = { kind: "user", userId: actorId } as const;
  const id = await withActor(actor, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('order-mail:' || $1))`, [orderId]); // 続けて押しても2通送らない
    const dup = await c.query(`SELECT 1 FROM core.order_mails WHERE order_id = $1 AND kind = $2 AND ok IS DISTINCT FROM false AND approved_at > now() - interval '1 minute'`, [orderId, kind]);
    if (dup.rowCount) return null;
    return (await c.query<{ id: number }>(`INSERT INTO core.order_mails (order_id, kind, approved_by) VALUES ($1, $2, $3) RETURNING id`, [orderId, kind, actorId])).rows[0].id;
  });
  if (id === null) return { ok: false, message: `${name}のメールは、送ったばかりです。` };

  const mail = orderMail(kind, {
    brand: customerBrandName(),
    url: orderPageUrl(publicUrl!, contact.token),
    orderNo: o.orderNo,
    orderedOn: ymd(o.orderedAt),
    items: o.items,
    total: o.total,
    shipBy: o.shipBy,
    carrier: o.carrier && o.carrier !== "other" ? carrierLabel[o.carrier] : null,
    trackingNos: o.tracking,
    notice: o.notice,
  });
  const sent = await mailToCustomer(actor, deps, contact.email, mail);
  await withActor(actor, (c) => c.query(`UPDATE core.order_mails SET finished_at = now(), ok = $2 WHERE id = $1`, [id, sent]));
  return sent ? { ok: true, message: `${name}のメールを送りました。` } : { ok: false, message: `${name}のメールを送れませんでした。「お客様へのメール」から、もう一度送ってください。` };
}
