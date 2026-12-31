import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { withActor } from "@/lib/db";
import { parseProductSerial } from "@/lib/product-page-calc";

// 届いた製品のシリアルを、お客様が注文のページで入れて確かめる（仕様書 F16）。
//   ・この注文で発送した個体と合ったときだけ、お客様の手元の製品として確定する（order_units.customer_confirmed_at）
//   ・合わないときは、どの製品のものかを教えない。別の個体のシリアルだったとき（取り違えのおそれ）と、続けて合わないときは社内に知らせる
//   ・orderId は、鍵の合った注文から、呼ぶ側（app/r/order/actions.ts）で決めて渡す

export const SERIAL_MISS = { notify: 3, perDay: 10 } as const;
export type SerialResult = { ok: true; mgmtNo: string } | { ok: false; message: string };

export async function confirmSerial(orderId: number, raw: unknown): Promise<SerialResult> {
  const serial = parseProductSerial(raw);
  if (!serial) return { ok: false, message: "製品シリアルは、英数字12文字です。本体のシールを見て、もう一度入れてください。" };
  return withActor({ kind: "system" }, async (c): Promise<SerialResult> => {
    const [o] = (await c.query<{ no: string }>(`SELECT external_order_no AS no FROM core.orders WHERE id = $1 AND channel = 'direct' AND status IN ('shipped', 'delivered') FOR UPDATE`, [orderId])).rows;
    if (!o) return { ok: false, message: "商品を発送したあとに、確かめられます。" };
    const [m] = (await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.order_serial_misses WHERE order_id = $1 AND created_at > now() - interval '1 day'`, [orderId])).rows;
    if (m.n >= SERIAL_MISS.perDay) return { ok: false, message: "続けて合わなかったので、しばらく止めています。明日もう一度お試しいただくか、お問い合わせください。" };
    const [u] = (
      await c.query<{ mgmtNo: string; linkId: number | null }>(
        `SELECT u.mgmt_no AS "mgmtNo", (SELECT ou.id FROM core.order_units ou WHERE ou.unit_id = u.id AND ou.order_id = $2 AND ou.unlinked_at IS NULL AND ou.link_method = 'shipping') AS "linkId"
           FROM core.units u WHERE u.product_serial = $1`,
        [serial, orderId],
      )
    ).rows;
    if (u?.linkId) {
      await c.query(`UPDATE core.order_units SET customer_confirmed_at = now() WHERE id = $1 AND customer_confirmed_at IS NULL`, [u.linkId]);
      return { ok: true, mgmtNo: u.mgmtNo };
    }
    await c.query(`INSERT INTO core.order_serial_misses (order_id) VALUES ($1)`, [orderId]);
    if (u || m.n + 1 >= SERIAL_MISS.notify) {
      await notifyOnce(
        c,
        `order-serial:${orderId}`,
        `直販 ${o.no}：お客様の入れた製品シリアルが、発送した個体と合いません`,
        u ? `入れられたのは ${u.mgmtNo} のシリアルです。別の製品を送っていないか、お客様に確かめてください。` : "お客様に、本体のシールの製品シリアルを確かめてください（読み間違いのこともあります）。",
        "ceo",
      );
    }
    return { ok: false, message: "このご注文で発送した製品のシリアルと合いませんでした。本体のシールを見て、もう一度入れてください。" };
  });
}
