import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor, type Actor } from "@/lib/db";
import { decryptToken, encryptToken } from "@/lib/freee/client";
import { addressAllowed, GmailError, refreshGmailToken, type Fetch, type GmailConfig } from "@/lib/gmail/client";
import { completeTask, findOpenTask } from "@/lib/tasks";

// Gmail との接続を DB に持つ（core.gmail_connections と、暗号化したリフレッシュトークン auth.gmail_tokens）。
// 暗号化は freee のトークンと同じやり方（AES-256-GCM）で、鍵は GMAIL_TOKEN_KEY（別の鍵）。

const SYSTEM = { kind: "system" } as const;
export const GMAIL_ALARM = "sync:gmail";

export type GmailConnectionView = {
  id: number;
  email: string;
  status: "active" | "needs_reauth";
  connectedAt: Date;
  connectedBy: string;
  lastReadAt: Date | null;
  lastError: string | null;
  /** 受信箱の返信を送る許可があるか（ないときはつなぎ直す） */
  canSend: boolean;
};

export async function getGmailConnection(): Promise<GmailConnectionView | null> {
  const [row] = await query<GmailConnectionView>(
    `SELECT c.id, c.email, c.status, c.connected_at AS "connectedAt", u.display_name AS "connectedBy",
            c.last_read_at AS "lastReadAt", c.last_error AS "lastError", c.can_send AS "canSend"
       FROM core.gmail_connections c JOIN core.users u ON u.id = c.connected_by
      WHERE c.status <> 'disconnected'`,
  );
  return row ?? null;
}

/** つなぐ（前の接続は解除してトークンを消す）。読めなくなったときの ToDo は閉じる */
export async function saveGmailConnection(actorId: number, config: GmailConfig, refreshToken: string, email: string, canSend = false): Promise<void> {
  const actor = { kind: "user" as const, userId: actorId };
  await withActor(actor, async (c) => {
    const old = await c.query<{ id: number }>(`SELECT id FROM core.gmail_connections WHERE status <> 'disconnected' FOR UPDATE`);
    for (const o of old.rows) {
      await c.query(`DELETE FROM auth.gmail_tokens WHERE connection_id = $1`, [o.id]);
      await c.query(`UPDATE core.gmail_connections SET status = 'disconnected', disconnected_at = now() WHERE id = $1`, [o.id]);
    }
    const r = await c.query<{ id: number }>(`INSERT INTO core.gmail_connections (email, connected_by, can_send) VALUES ($1, $2, $3) RETURNING id`, [
      email.toLowerCase(),
      actorId,
      canSend,
    ]);
    await c.query(`INSERT INTO auth.gmail_tokens (connection_id, refresh_token_enc) VALUES ($1, $2)`, [
      r.rows[0].id,
      encryptToken(config.tokenKey, refreshToken),
    ]);
    const alarm = await findOpenTask(c, "system", GMAIL_ALARM);
    if (alarm) await completeTask(c, actor, alarm.id, null, { reconnected: true });
  });
}

export async function disconnectGmail(actorId: number): Promise<boolean> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query<{ id: number }>(
      `UPDATE core.gmail_connections SET status = 'disconnected', disconnected_at = now() WHERE status <> 'disconnected' RETURNING id`,
    );
    for (const row of r.rows) await c.query(`DELETE FROM auth.gmail_tokens WHERE connection_id = $1`, [row.id]);
    return (r.rowCount ?? 0) > 0;
  });
}

export type GmailAccess = { ok: true; accessToken: string; connectionId: number } | { ok: false; error: string; needsReauth: boolean };

/** アクセストークンを取る。つないでよいアドレスでなければ使わない。つなぎ直しが要るときは needs_reauth にする */
export async function getGmailAccess(config: GmailConfig, actor: Actor = SYSTEM, f: Fetch = fetch): Promise<GmailAccess> {
  return withActor(actor, async (c) => {
    const r = await c.query<{ id: number; email: string; status: string; enc: string | null }>(
      `SELECT gc.id, gc.email, gc.status, t.refresh_token_enc AS enc
         FROM core.gmail_connections gc LEFT JOIN auth.gmail_tokens t ON t.connection_id = gc.id
        WHERE gc.status <> 'disconnected' FOR UPDATE OF gc`,
    );
    const row = r.rows[0];
    if (!row) return { ok: false, error: "Gmail にまだつないでいません。", needsReauth: true };
    if (row.status === "needs_reauth") return { ok: false, error: "Gmail につなぎ直してください。", needsReauth: true };
    if (!addressAllowed(config, row.email)) {
      return { ok: false, error: "この環境で読んでよいアドレスではありません。接続を解除して、正しいアドレスでつなぎ直してください。", needsReauth: true };
    }
    const markReauth = async (message: string) => {
      await c.query(`UPDATE core.gmail_connections SET status = 'needs_reauth', last_error = $2 WHERE id = $1`, [row.id, message.slice(0, 300)]);
      return { ok: false as const, error: message, needsReauth: true };
    };
    const refresh = row.enc ? decryptToken(config.tokenKey, row.enc) : null;
    if (!refresh) return markReauth("保存したトークンを読めませんでした（鍵が変わった可能性）。Gmail につなぎ直してください。");
    try {
      const t = await refreshGmailToken(config, refresh, f);
      if (t.refreshToken) {
        await c.query(`UPDATE auth.gmail_tokens SET refresh_token_enc = $2, updated_at = now() WHERE connection_id = $1`, [
          row.id,
          encryptToken(config.tokenKey, t.refreshToken),
        ]);
      }
      return { ok: true, accessToken: t.accessToken, connectionId: row.id };
    } catch (e) {
      if (e instanceof GmailError && e.needsReauth) return markReauth(`${e.message} Gmail につなぎ直してください。`);
      const message = e instanceof Error ? e.message : "不明なエラー";
      await c.query(`UPDATE core.gmail_connections SET last_error = $2 WHERE id = $1`, [row.id, message.slice(0, 300)]);
      return { ok: false, error: message, needsReauth: false };
    }
  });
}

/** 読み込みに失敗したら ToDo（代表）、読めたら閉じる */
export async function reportGmailHealth(ok: boolean, error: string | null): Promise<void> {
  await withActor(SYSTEM, async (c) => {
    if (ok) {
      const t = await findOpenTask(c, "system", GMAIL_ALARM);
      if (t) await completeTask(c, SYSTEM, t.id, null, { recovered: true });
    } else {
      await notifyOnce(
        c,
        GMAIL_ALARM,
        "仕入れ用の Gmail を読めません",
        `注文確認メールから仕入れの下書きを作れていません。設定の「Gmail（仕入れのメール）」を確かめてください。最後のエラー：${error ?? "不明"}`,
        "ceo",
      );
    }
  });
}
