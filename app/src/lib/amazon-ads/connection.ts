import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { AdsError, refreshAdsToken, type Fetch } from "@/lib/amazon-ads/client";
import type { AdsConfig } from "@/lib/amazon-ads/calc";
import { query, withActor, type Actor } from "@/lib/db";
import { decryptToken, encryptToken } from "@/lib/freee/client";
import { completeTask, findOpenTask } from "@/lib/tasks";

// 広告 API との接続を DB に持つ（core.ads_connections と、暗号化したリフレッシュトークン auth.ads_tokens）。
// 暗号化は freee・Gmail と同じやり方（AES-256-GCM）で、鍵は ADS_TOKEN_KEY（別の鍵）。

const SYSTEM = { kind: "system" } as const;
export const ADS_ALARM = "sync:amazon-ads";

export type AdsConnectionView = {
  id: number;
  profileId: string | null;
  accountName: string | null;
  status: "active" | "needs_reauth";
  connectedAt: Date;
  connectedBy: string;
  lastSyncedAt: Date | null;
  lastError: string | null;
};

export async function getAdsConnection(): Promise<AdsConnectionView | null> {
  const [row] = await query<AdsConnectionView>(
    `SELECT c.id, c.profile_id AS "profileId", c.account_name AS "accountName", c.status, c.connected_at AS "connectedAt",
            u.display_name AS "connectedBy", c.last_synced_at AS "lastSyncedAt", c.last_error AS "lastError"
       FROM core.ads_connections c JOIN core.users u ON u.id = c.connected_by
      WHERE c.status <> 'disconnected'`,
  );
  return row ?? null;
}

/** つなぐ（前の接続は解除してトークンを消す）。プロファイルは、1つだけならここで決める */
export async function saveAdsConnection(
  actorId: number,
  config: AdsConfig,
  refreshToken: string,
  profile: { profileId: string; name: string } | null,
): Promise<void> {
  const actor = { kind: "user" as const, userId: actorId };
  await withActor(actor, async (c) => {
    const old = await c.query<{ id: number }>(`SELECT id FROM core.ads_connections WHERE status <> 'disconnected' FOR UPDATE`);
    for (const o of old.rows) {
      await c.query(`DELETE FROM auth.ads_tokens WHERE connection_id = $1`, [o.id]);
      await c.query(`UPDATE core.ads_connections SET status = 'disconnected', disconnected_at = now() WHERE id = $1`, [o.id]);
    }
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.ads_connections (profile_id, account_name, connected_by) VALUES ($1, $2, $3) RETURNING id`,
      [profile?.profileId ?? null, profile?.name ?? null, actorId],
    );
    await c.query(`INSERT INTO auth.ads_tokens (connection_id, refresh_token_enc) VALUES ($1, $2)`, [r.rows[0].id, encryptToken(config.tokenKey, refreshToken)]);
    const alarm = await findOpenTask(c, "system", ADS_ALARM);
    if (alarm) await completeTask(c, actor, alarm.id, null, { reconnected: true });
  });
}

/** プロファイル（日本のマーケットプレイスの出品者）を決める */
export async function setAdsProfile(actorId: number, profile: { profileId: string; name: string }): Promise<boolean> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query(`UPDATE core.ads_connections SET profile_id = $1, account_name = $2 WHERE status <> 'disconnected'`, [profile.profileId, profile.name]);
    return r.rowCount === 1;
  });
}

export async function disconnectAds(actorId: number): Promise<boolean> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query<{ id: number }>(
      `UPDATE core.ads_connections SET status = 'disconnected', disconnected_at = now() WHERE status <> 'disconnected' RETURNING id`,
    );
    for (const row of r.rows) await c.query(`DELETE FROM auth.ads_tokens WHERE connection_id = $1`, [row.id]);
    return (r.rowCount ?? 0) > 0;
  });
}

export type AdsAccess =
  | { ok: true; accessToken: string; connectionId: number; profileId: string | null }
  | { ok: false; error: string; needsReauth: boolean };

/** アクセストークンを取る。つなぎ直しが要るときは needs_reauth にする */
export async function getAdsAccess(config: AdsConfig, actor: Actor = SYSTEM, f: Fetch = fetch): Promise<AdsAccess> {
  return withActor(actor, async (c) => {
    const r = await c.query<{ id: number; status: string; profile_id: string | null; enc: string | null }>(
      `SELECT ac.id, ac.status, ac.profile_id, t.refresh_token_enc AS enc
         FROM core.ads_connections ac LEFT JOIN auth.ads_tokens t ON t.connection_id = ac.id
        WHERE ac.status <> 'disconnected' FOR UPDATE OF ac`,
    );
    const row = r.rows[0];
    if (!row) return { ok: false, error: "広告 API にまだつないでいません。", needsReauth: true };
    if (row.status === "needs_reauth") return { ok: false, error: "広告 API につなぎ直してください。", needsReauth: true };
    const markReauth = async (message: string) => {
      await c.query(`UPDATE core.ads_connections SET status = 'needs_reauth', last_error = $2 WHERE id = $1`, [row.id, message.slice(0, 300)]);
      return { ok: false as const, error: message, needsReauth: true };
    };
    const refresh = row.enc ? decryptToken(config.tokenKey, row.enc) : null;
    if (!refresh) return markReauth("保存したトークンを読めませんでした（鍵が変わった可能性）。広告 API につなぎ直してください。");
    try {
      const t = await refreshAdsToken(config, refresh, f);
      if (t.refreshToken) {
        await c.query(`UPDATE auth.ads_tokens SET refresh_token_enc = $2, updated_at = now() WHERE connection_id = $1`, [row.id, encryptToken(config.tokenKey, t.refreshToken)]);
      }
      return { ok: true, accessToken: t.accessToken, connectionId: row.id, profileId: row.profile_id };
    } catch (e) {
      if (e instanceof AdsError && e.needsReauth) return markReauth(`${e.message} 広告 API につなぎ直してください。`);
      const message = e instanceof Error ? e.message : "不明なエラー";
      await c.query(`UPDATE core.ads_connections SET last_error = $2 WHERE id = $1`, [row.id, message.slice(0, 300)]);
      return { ok: false, error: message, needsReauth: false };
    }
  });
}

/** 読み込みに失敗したら ToDo（代表）、読めたら閉じる */
export async function reportAdsHealth(ok: boolean, error: string | null): Promise<void> {
  await withActor(SYSTEM, async (c) => {
    if (ok) {
      const t = await findOpenTask(c, "system", ADS_ALARM);
      if (t) await completeTask(c, SYSTEM, t.id, null, { recovered: true });
    } else {
      await notifyOnce(
        c,
        ADS_ALARM,
        "Amazon 広告の実績を読めません",
        `売上サマリーの広告の数字が止まっています。設定の「Amazon 広告」を確かめてください。最後のエラー：${error ?? "不明"}`,
        "ceo",
      );
    }
  });
}
