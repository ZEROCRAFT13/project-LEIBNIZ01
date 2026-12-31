import "server-only";
import { query, withActor } from "@/lib/db";
import { lockOrder, Refused, run, shipByDue, type FbmResult } from "@/lib/fbm";
import { MAIL_TEXT_VERSION, type OrderMailKind } from "@/lib/order-mail-calc";
import { findOpenTask, setTaskDue } from "@/lib/tasks";

// 注文のお知らせ（問題が発生したとき）と、送ったメールの記録・文面の承認（仕様書 F16）。
// Amazon の自社出荷では社内の記録だけ（お客様には出ない。連絡はセラーセントラルから人が行う）

export type OrderNotice = { id: number; body: string; shipBy: string | null; postedAt: Date; postedBy: string; resolvedAt: Date | null };

export async function listOrderNotices(orderId: number): Promise<OrderNotice[]> {
  return query<OrderNotice>(
    `SELECT n.id, n.body, n.ship_by::text AS "shipBy", n.posted_at AS "postedAt", u.display_name AS "postedBy", n.resolved_at AS "resolvedAt"
       FROM core.order_notices n JOIN core.users u ON u.id = n.posted_by WHERE n.order_id = $1 ORDER BY n.id DESC LIMIT 20`,
    [orderId],
  );
}

/** お知らせを出す。直販で新しい発送予定日があれば、注文の予定日と ToDo の期限も変える */
export async function postOrderNotice(actorId: number, orderId: number, rawBody: unknown, rawShipBy: unknown): Promise<FbmResult> {
  const body = (typeof rawBody === "string" ? rawBody : "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").normalize("NFC").trim();
  if (body.length < 1 || body.length > 1000) return { ok: false, message: "お知らせの文を、1000文字までで書いてください。" };
  const sb = typeof rawShipBy === "string" ? rawShipBy.trim() : "";
  if (sb && (!/^\d{4}-\d{2}-\d{2}$/.test(sb) || new Date(`${sb}T00:00:00Z`).toISOString().slice(0, 10) !== sb)) return { ok: false, message: "発送予定日は日付で入れてください。" };
  return run(actorId, async (c) => {
    const o = await lockOrder(c, orderId);
    if (o.channel === "direct" && !o.confirmed) throw new Refused("注文を確定してから出してください。");
    if (o.status !== "open") throw new Refused("発送した・取り消した注文には出せません。");
    const open = await c.query(`SELECT 1 FROM core.order_notices WHERE order_id = $1 AND resolved_at IS NULL`, [orderId]);
    if (open.rowCount) throw new Refused("終わっていないお知らせがあります。先に「解決した」を押してください。");
    const shipBy = o.channel === "direct" && sb ? sb : null;
    await c.query(`INSERT INTO core.order_notices (order_id, body, ship_by, posted_by) VALUES ($1, $2, $3, $4)`, [orderId, body, shipBy, actorId]);
    if (shipBy) {
      await c.query(`UPDATE core.orders SET ship_by = $2 WHERE id = $1`, [orderId, shipBy]);
      const task = await findOpenTask(c, "system", `order:${orderId}`);
      if (task) await setTaskDue(c, { kind: "user", userId: actorId }, task.id, await shipByDue(c, shipBy));
    }
    return { ok: true, message: o.channel === "direct" ? "お客様のページに出しました。" : "記録しました。" };
  });
}

/** 解決した（お客様のページから消える） */
export async function resolveOrderNotice(actorId: number, orderId: number): Promise<FbmResult> {
  return run(actorId, async (c) => {
    const r = await c.query(`UPDATE core.order_notices SET resolved_at = now(), resolved_by = $2 WHERE order_id = $1 AND resolved_at IS NULL`, [orderId, actorId]);
    if (r.rowCount !== 1) throw new Refused("終わっていないお知らせはありません。");
    return { ok: true, message: "解決したことを記録しました。" };
  });
}

/** 代表が、いまの文面を確かめて認めているか */
export async function mailTextApproved(): Promise<boolean> {
  const [r] = await query<{ v: string | null }>(`SELECT value #>> '{}' AS v FROM core.settings WHERE key = 'order_mail_text'`);
  return r?.v === String(MAIL_TEXT_VERSION);
}

/** 文面を認める（代表だけ。呼ぶ側で確かめる）。画面に出ていた版がいまの版でなければ断る */
export async function approveMailText(actorId: number, version: unknown): Promise<FbmResult> {
  if (String(version) !== String(MAIL_TEXT_VERSION)) return { ok: false, message: "文面が変わりました。画面を読み直してください。" };
  await withActor({ kind: "user", userId: actorId }, (c) => c.query(`UPDATE core.settings SET value = $1::jsonb WHERE key = 'order_mail_text'`, [JSON.stringify(MAIL_TEXT_VERSION)]));
  return { ok: true, message: "この文面で送れるようにしました。" };
}

export type OrderMailRow = { id: number; kind: OrderMailKind; at: Date; by: string; ok: boolean | null };
export async function listOrderMails(orderId: number): Promise<OrderMailRow[]> {
  return query<OrderMailRow>(
    `SELECT m.id, m.kind, m.approved_at AS at, u.display_name AS by, m.ok FROM core.order_mails m JOIN core.users u ON u.id = m.approved_by
      WHERE m.order_id = $1 ORDER BY m.id DESC LIMIT 30`,
    [orderId],
  );
}
