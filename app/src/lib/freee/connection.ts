import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor, type Actor } from "@/lib/db";
import {
  companyAllowed,
  countFreeeMasters,
  decryptToken,
  encryptToken,
  FreeeError,
  refreshFreeeToken,
  type FreeeConfig,
  type FreeeTokens,
} from "@/lib/freee/client";
import { completeTask, findOpenTask } from "@/lib/tasks";

// freee との接続を DB に持つ（core.freee_connections と、暗号化したリフレッシュトークン auth.freee_tokens）。
//   リフレッシュトークンは一度使うと置き換わるので、更新は行を押さえて1つずつ行い、新しいものを必ず保存し直す。
//   アクセストークンは保存せず、使うたびに取り直す。

type Fetch = typeof fetch;
const SYSTEM = { kind: "system" } as const;
const ALARM = "sync:freee";

export type FreeeConnectionView = {
  id: number;
  companyId: number;
  companyName: string;
  status: "active" | "needs_reauth";
  connectedAt: Date;
  connectedBy: string;
  lastRefreshedAt: Date | null;
  lastError: string | null;
};

/** 今の接続（解除したものは返さない） */
export async function getFreeeConnection(): Promise<FreeeConnectionView | null> {
  const [row] = await query<FreeeConnectionView>(
    `SELECT c.id, c.company_id AS "companyId", c.company_name AS "companyName", c.status,
            c.connected_at AS "connectedAt", u.display_name AS "connectedBy",
            c.last_refreshed_at AS "lastRefreshedAt", c.last_error AS "lastError"
       FROM core.freee_connections c JOIN core.users u ON u.id = c.connected_by
      WHERE c.status <> 'disconnected'`,
  );
  return row ?? null;
}

/** 認可が済んだ接続を保存する（前の接続があれば解除してから） */
export async function saveFreeeConnection(
  actorId: number,
  config: FreeeConfig,
  tokens: FreeeTokens,
  companyId: number,
  companyName: string,
): Promise<void> {
  await withActor({ kind: "user", userId: actorId }, async (c) => {
    const old = await c.query<{ id: number }>(
      `UPDATE core.freee_connections SET status = 'disconnected', disconnected_at = now()
        WHERE status <> 'disconnected' RETURNING id`,
    );
    for (const o of old.rows) await c.query(`DELETE FROM auth.freee_tokens WHERE connection_id = $1`, [o.id]);
    const r = await c.query<{ id: number }>(
      `INSERT INTO core.freee_connections (company_id, company_name, connected_by, last_refreshed_at)
       VALUES ($1, $2, $3, now()) RETURNING id`,
      [companyId, companyName, actorId],
    );
    await c.query(`INSERT INTO auth.freee_tokens (connection_id, refresh_token_enc) VALUES ($1, $2)`, [
      r.rows[0].id,
      encryptToken(config.tokenKey, tokens.refreshToken),
    ]);
    const alarm = await findOpenTask(c, "system", ALARM);
    if (alarm) await completeTask(c, { kind: "user", userId: actorId }, alarm.id, null, { reconnected: true });
  });
}

/** 接続を解除する（保存したトークンを消す。freee 側の「連携中のアプリ」からも外してもらう） */
export async function disconnectFreee(actorId: number): Promise<boolean> {
  return withActor({ kind: "user", userId: actorId }, async (c) => {
    const r = await c.query<{ id: number }>(
      `UPDATE core.freee_connections SET status = 'disconnected', disconnected_at = now()
        WHERE status <> 'disconnected' RETURNING id`,
    );
    for (const o of r.rows) await c.query(`DELETE FROM auth.freee_tokens WHERE connection_id = $1`, [o.id]);
    return r.rows.length > 0;
  });
}

export type FreeeAccess = { accessToken: string; companyId: number };
export type FreeeAccessResult = { ok: true; access: FreeeAccess } | { ok: false; error: string; needsReauth: boolean };

/**
 * アクセストークンを取る（リフレッシュトークンを使って、新しいものを保存し直す）。
 * 接続の行を押さえて行うので、同時に呼ばれても古いトークンを二度使わない。
 * つなぎ直しが要るとき（期限切れ・解除・鍵の違い）は status を needs_reauth にする。
 */
export async function getFreeeAccess(config: FreeeConfig, actor: Actor = SYSTEM, f: Fetch = fetch): Promise<FreeeAccessResult> {
  return withActor(actor, async (c) => {
    const r = await c.query<{ id: number; companyId: number; status: string; enc: string | null }>(
      `SELECT fc.id, fc.company_id AS "companyId", fc.status, t.refresh_token_enc AS enc
         FROM core.freee_connections fc LEFT JOIN auth.freee_tokens t ON t.connection_id = fc.id
        WHERE fc.status <> 'disconnected'
        FOR UPDATE OF fc`,
    );
    const row = r.rows[0];
    if (!row) return { ok: false, error: "freee にまだつないでいません。", needsReauth: true };
    if (row.status === "needs_reauth") return { ok: false, error: "freee につなぎ直してください。", needsReauth: true };
    // 検証から本番の帳簿に書かないよう、この環境でつないでよい事業所でなければ使わない
    if (!companyAllowed(config, row.companyId)) {
      return { ok: false, error: "この環境でつないでよい事業所ではありません。接続を解除して、正しい事業所につなぎ直してください。", needsReauth: true };
    }

    const markReauth = async (message: string) => {
      await c.query(`UPDATE core.freee_connections SET status = 'needs_reauth', last_error = $2 WHERE id = $1`, [
        row.id,
        message.slice(0, 300),
      ]);
      return { ok: false as const, error: message, needsReauth: true };
    };
    const refresh = row.enc ? decryptToken(config.tokenKey, row.enc) : null;
    if (!refresh) return markReauth("保存したトークンを読めませんでした（鍵が変わった可能性）。freee につなぎ直してください。");

    let tokens: FreeeTokens;
    try {
      tokens = await refreshFreeeToken(config, refresh, f);
    } catch (e) {
      if (e instanceof FreeeError && e.needsReauth) return markReauth(`${e.message} freee につなぎ直してください。`);
      const message = e instanceof Error ? e.message : "不明なエラー";
      await c.query(`UPDATE core.freee_connections SET last_error = $2 WHERE id = $1`, [row.id, message.slice(0, 300)]);
      return { ok: false, error: message, needsReauth: false };
    }
    await c.query(`UPDATE auth.freee_tokens SET refresh_token_enc = $2, updated_at = now() WHERE connection_id = $1`, [
      row.id,
      encryptToken(config.tokenKey, tokens.refreshToken),
    ]);
    await c.query(`UPDATE core.freee_connections SET last_refreshed_at = now(), last_error = NULL WHERE id = $1`, [row.id]);
    return { ok: true, access: { accessToken: tokens.accessToken, companyId: row.companyId } };
  });
}

/** 接続の確認（画面のボタン）：勘定科目と口座の数を読む */
export async function checkFreeeConnection(
  actorId: number,
  config: FreeeConfig,
  f: Fetch = fetch,
): Promise<{ ok: true; accountItems: number; walletables: number } | { ok: false; error: string }> {
  const a = await getFreeeAccess(config, { kind: "user", userId: actorId }, f);
  if (!a.ok) return { ok: false, error: a.error };
  try {
    return { ok: true, ...(await countFreeeMasters(a.access.accessToken, a.access.companyId, f)) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "不明なエラー" };
  }
}

/**
 * 毎日1回、トークンを更新しておく（90日使わないと切れるため）。
 * つないでいなければ何もしない。失敗したら ToDo に出し、次に成功したら閉じる。
 */
export async function freeeKeepalive(
  config: FreeeConfig,
  f: Fetch = fetch,
): Promise<{ ok: boolean; connected: boolean; error?: string }> {
  const run = await withActor(SYSTEM, (c) =>
    c.query<{ id: number }>(`INSERT INTO core.integration_runs (kind, mode) VALUES ('freee_keepalive', 'scheduled') RETURNING id`),
  );
  const runId = run.rows[0].id;
  const conn = await getFreeeConnection();
  const a = conn ? await getFreeeAccess(config, SYSTEM, f) : null;
  const ok = !conn || (a?.ok ?? false);
  const error = a && !a.ok ? a.error : undefined;
  await withActor(SYSTEM, async (c) => {
    await c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = $2, error = $3, summary = $4 WHERE id = $1`, [
      runId,
      ok,
      error?.slice(0, 300) ?? null,
      JSON.stringify({ connected: conn !== null }),
    ]);
    if (ok) {
      const alarm = await findOpenTask(c, "system", ALARM);
      if (alarm) await completeTask(c, SYSTEM, alarm.id, null, { recoveredRunId: runId });
    } else {
      await notifyOnce(
        c,
        ALARM,
        "freee との接続が切れています",
        `freee への記帳や明細の読み込みができません。設定の「freee との接続」からつなぎ直してください。最後のエラー：${error ?? "不明"}`,
        "ceo",
      );
    }
  });
  return { ok, connected: conn !== null, error };
}
