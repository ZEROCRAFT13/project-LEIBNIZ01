import "server-only";
import webpush from "web-push";
import { query, withActor } from "@/lib/db";
import { deliveryOutcome, parseSubscription, pushPayload, vapidKeysFromPem, type SubscriptionInput } from "@/lib/push/push-calc";

// スマホへの知らせ（Web プッシュ。広告運用 追加設計書 7章）
//   ・本人がその端末で「知らせを受け取る」を押して登録する（push_subscriptions）
//   ・至急の ToDo（いまはセールのもの）ができたら、その ToDo の担当の人の端末に、題名だけを知らせる。同じ ToDo は一度だけ
//   ・鍵（PUSH_VAPID_KEY）がない環境では何もしない

export type Sender = (sub: SubscriptionInput, payload: string) => Promise<number | null>;

function keys(env: Record<string, string | undefined> = process.env) {
  return vapidKeysFromPem(env.PUSH_VAPID_KEY);
}

/** 画面に渡す公開鍵（鍵がない環境では null） */
export function pushPublicKey(env: Record<string, string | undefined> = process.env): string | null {
  return keys(env)?.publicKey ?? null;
}

/** web-push で送る（返すのは HTTP の状態。届かなければ null） */
export function webPushSender(env: Record<string, string | undefined> = process.env): Sender | null {
  const k = keys(env);
  if (!k) return null;
  const subject = (env.APP_URL ?? "").startsWith("https://") ? (env.APP_URL as string) : "mailto:noreply@example.invalid";
  return async (sub, payload) => {
    try {
      const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
        vapidDetails: { subject, publicKey: k.publicKey, privateKey: k.privateKey },
        TTL: 3600,
        urgency: "high",
      });
      return r.statusCode;
    } catch (e) {
      const status = (e as { statusCode?: unknown }).statusCode;
      return typeof status === "number" ? status : null;
    }
  };
}

export async function saveSubscription(userId: number, v: unknown, label: string | null): Promise<{ ok: boolean; message: string }> {
  const s = parseSubscription(v);
  if (!s) return { ok: false, message: "この端末の知らせの宛先を読めませんでした。" };
  await withActor({ kind: "user", userId }, async (c) => {
    // 同じ端末をほかの人が使っていたら、その登録は消す（宛先は1つの端末に1つ）
    await c.query(`DELETE FROM core.push_subscriptions WHERE endpoint = $1`, [s.endpoint]);
    await c.query(`INSERT INTO core.push_subscriptions (user_id, endpoint, p256dh, auth, label) VALUES ($1, $2, $3, $4, $5)`, [
      userId, s.endpoint, s.p256dh, s.auth, label ? label.slice(0, 100) : null,
    ]);
  });
  return { ok: true, message: "この端末で至急の知らせを受け取ります。" };
}

export async function removeSubscription(userId: number, endpoint: unknown): Promise<{ ok: boolean; message: string }> {
  if (typeof endpoint !== "string" || endpoint === "") return { ok: false, message: "端末が分かりません。" };
  await withActor({ kind: "user", userId }, (c) => c.query(`DELETE FROM core.push_subscriptions WHERE endpoint = $1 AND user_id = $2`, [endpoint, userId]));
  return { ok: true, message: "この端末では知らせを受け取りません。" };
}

export async function countMySubscriptions(userId: number): Promise<number> {
  const [r] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM core.push_subscriptions WHERE user_id = $1`, [userId]);
  return r?.n ?? 0;
}

async function deliver(send: Sender, userIds: number[], payload: string): Promise<{ devices: number; delivered: number }> {
  const subs = await query<{ id: number; endpoint: string; p256dh: string; auth: string }>(
    `SELECT id::int AS id, endpoint, p256dh, auth FROM core.push_subscriptions WHERE user_id = ANY($1::bigint[]) ORDER BY id`,
    [userIds],
  );
  let delivered = 0;
  for (const s of subs) {
    const outcome = deliveryOutcome(await send(s, payload));
    await withActor({ kind: "system" }, (c) =>
      outcome === "ok"
        ? c.query(`UPDATE core.push_subscriptions SET last_ok_at = now(), failed_count = 0 WHERE id = $1`, [s.id])
        : outcome === "gone"
          ? c.query(`DELETE FROM core.push_subscriptions WHERE id = $1`, [s.id])
          : c.query(`UPDATE core.push_subscriptions SET failed_count = failed_count + 1 WHERE id = $1`, [s.id]),
    );
    if (outcome === "ok") delivered += 1;
  }
  return { devices: subs.length, delivered };
}

/** 試しに自分の端末へ送る */
export async function sendTestPush(userId: number, send: Sender | null = webPushSender()): Promise<{ ok: boolean; message: string }> {
  if (!send) return { ok: false, message: "この環境には知らせの鍵がありません（PUSH_ENABLED）。" };
  const r = await deliver(send, [userId], pushPayload("試しの知らせです。届いていれば設定はできています。", "/ads"));
  if (r.devices === 0) return { ok: false, message: "知らせを受け取る端末がありません。先に「この端末で受け取る」を押してください。" };
  return { ok: r.delivered > 0, message: `${r.devices}台に送り、${r.delivered}台に届けました。` };
}

/**
 * 至急の ToDo を知らせる（定期の処理から）。いまはセールの ToDo（source_ref が ads-sale:）だけ：題名に個人情報が入らないもの。
 * 終わっていない・24時間以内にできた・まだ知らせていないものを、担当の人（いなければ代表の役割の人）の端末へ
 */
export async function pushUrgentTasks(send: Sender | null = webPushSender()): Promise<{ tasks: number; delivered: number }> {
  if (!send) return { tasks: 0, delivered: 0 };
  const tasks = await query<{ id: number; title: string; user_ids: number[] }>(
    `SELECT t.id::int AS id, t.title,
            CASE WHEN t.assignee_user_id IS NOT NULL THEN ARRAY[t.assignee_user_id::int]
                 ELSE coalesce((SELECT array_agg(ra.user_id::int) FROM core.role_assignments ra JOIN core.users u ON u.id = ra.user_id AND u.active
                                 WHERE ra.role_code = t.role_code AND ra.valid_from <= now() AND (ra.valid_to IS NULL OR ra.valid_to > now())), '{}') END AS user_ids
       FROM core.tasks t
      WHERE t.source_kind = 'system' AND t.source_ref LIKE 'ads-sale:%'
        AND t.status IN ('todo', 'in_progress', 'awaiting_approval') AND t.created_at > now() - interval '24 hours'
        AND NOT EXISTS (SELECT 1 FROM core.push_deliveries d WHERE d.task_id = t.id)
      ORDER BY t.id`,
  );
  let delivered = 0;
  for (const t of tasks) {
    const r = await deliver(send, t.user_ids, pushPayload(t.title, "/ads"));
    delivered += r.delivered;
    await withActor({ kind: "system" }, (c) =>
      c.query(`INSERT INTO core.push_deliveries (task_id, devices, delivered) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [t.id, r.devices, r.delivered]),
    );
  }
  return { tasks: tasks.length, delivered };
}
