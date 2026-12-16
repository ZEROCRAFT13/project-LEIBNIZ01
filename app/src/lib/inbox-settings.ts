import "server-only";
import { query, withActor, type Actor } from "@/lib/db";
import { checkSignature } from "@/lib/pii/reply-calc";

// 受信箱の設定（返信の署名）。会社の情報なので個人情報ではない（core.settings）。

export type Signatures = { gmail: string; amazon: string };

export async function getSignatures(): Promise<Signatures> {
  const rows = await query<{ key: string; value: unknown }>(
    `SELECT key, value FROM core.settings WHERE key IN ('inbox.signature.gmail', 'inbox.signature.amazon')`,
  );
  const get = (k: string) => {
    const v = rows.find((r) => r.key === k)?.value;
    return typeof v === "string" ? v : "";
  };
  return { gmail: get("inbox.signature.gmail"), amazon: get("inbox.signature.amazon") };
}

export async function saveSignatures(actor: Actor, input: { gmail: unknown; amazon: unknown }): Promise<{ ok: boolean; message: string }> {
  const g = checkSignature(input.gmail, "gmail");
  if (!g.ok) return { ok: false, message: `メール用：${g.message}` };
  const a = checkSignature(input.amazon, "amazon");
  if (!a.ok) return { ok: false, message: a.message };
  await withActor(actor, async (c) => {
    for (const [key, value] of [
      ["inbox.signature.gmail", g.value],
      ["inbox.signature.amazon", a.value],
    ] as const) {
      await c.query(
        `INSERT INTO core.settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value WHERE core.settings.value IS DISTINCT FROM EXCLUDED.value`,
        [key, JSON.stringify(value)],
      );
    }
  });
  return { ok: true, message: "署名を保存しました。次に送る返信から付きます。" };
}
