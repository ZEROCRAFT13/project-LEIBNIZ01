import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { query, withActor, type Actor } from "@/lib/db";
import { gmailGet, newMailQuery, type Fetch, type GmailConfig } from "@/lib/gmail/client";
import { getGmailAccess, reportGmailHealth } from "@/lib/gmail/connection";
import { extractMailText, type GmailPart } from "@/lib/gmail/mime";
import { todayJst } from "@/lib/format";
import { looksLikeShopMail } from "@/lib/order-mail";
import { createDraftFromMail } from "@/lib/purchase-drafts";
import { applyWaitingMailEvents } from "@/lib/purchase-mail-events";
import { parseShippingMail, type MailEvent } from "@/lib/shipping-mail";
import { completeTask, findOpenTask } from "@/lib/tasks";

// 仕入れ用のアドレスに届いた注文確認メールを Gmail から読み、仕入れの下書きを作る（仕様書 F3）。
// 発送・配達のメールなら、注文番号・運送会社・追跡番号を読み、仕入れの「モノ」の状態を進める（purchase-mail-events.ts）。
//   ・まだ読んでいないメールだけを読む。結果（下書き・発送の知らせ・注文のメールではない・もうある・読めない）と Gmail の ID だけを残す
//   ・本文は読み取りに使うだけで、保存もログもしない（宛名・住所が入るため）。下書きは人が確かめて確定する
//   ・下書きができたら、確かめる ToDo（工場長）を出す。確定待ちがなくなれば閉じる

const KIND = "gmail_purchases";
const MAX_MESSAGES = 200;
const DRAFT_TODO = "purchase-drafts:open";
const UNREADABLE_TODO = "gmail:unreadable";

export type GmailImportSummary = {
  listed: number;
  read: number;
  drafts: number;
  /** 発送・配達のメール */
  shipping: number;
  notOrder: number;
  duplicate: number;
  errors: number;
};
export type GmailImportResult = { ok: true; summary: GmailImportSummary } | { ok: false; error: string; needsReauth?: boolean };

type ListReply = { messages?: { id?: unknown }[]; nextPageToken?: unknown };
type MessageReply = { id?: unknown; internalDate?: unknown; payload?: GmailPart };

export async function importPurchaseMails(
  config: GmailConfig,
  actor: Actor,
  mode: "manual" | "scheduled",
  days: number,
  f: Fetch = fetch,
): Promise<GmailImportResult> {
  const run = await withActor(actor, (c) =>
    c.query<{ id: number }>(`INSERT INTO core.integration_runs (kind, mode) VALUES ($1, $2) RETURNING id`, [KIND, mode]),
  );
  const runId = run.rows[0].id;
  const summary: GmailImportSummary = { listed: 0, read: 0, drafts: 0, shipping: 0, notOrder: 0, duplicate: 0, errors: 0 };
  const finish = async (ok: boolean, error: string | null) => {
    await withActor(actor, async (c) => {
      await c.query(`UPDATE core.integration_runs SET finished_at = now(), ok = $2, error = $3, summary = $4 WHERE id = $1`, [
        runId,
        ok,
        error?.slice(0, 300) ?? null,
        JSON.stringify(summary),
      ]);
    });
    if (mode === "scheduled") await reportGmailHealth(ok, error);
  };

  const access = await getGmailAccess(config, actor, f);
  if (!access.ok) {
    await finish(false, access.error);
    return { ok: false, error: access.error, needsReauth: access.needsReauth };
  }

  try {
    // 新しいメールの ID（最近 days 日。多くても 200 通）
    const ids: string[] = [];
    let pageToken = "";
    while (ids.length < MAX_MESSAGES) {
      const q: Record<string, string> = { q: newMailQuery(days, config.toAddress), maxResults: "100" };
      if (pageToken) q.pageToken = pageToken;
      const r = (await gmailGet(access.accessToken, "/messages", q, f)) as ListReply;
      for (const m of r.messages ?? []) if (typeof m.id === "string" && /^[0-9a-f]{8,32}$/.test(m.id)) ids.push(m.id);
      if (typeof r.nextPageToken !== "string" || r.nextPageToken === "") break;
      pageToken = r.nextPageToken;
    }
    summary.listed = ids.length;
    const done = new Set(
      (await query<{ id: string }>(`SELECT message_id AS id FROM core.gmail_messages WHERE message_id = ANY($1)`, [ids])).map((r) => r.id),
    );

    const unreadable: string[] = []; // 読めなかったショップのメール
    for (const id of ids.filter((x) => !done.has(x))) {
      let msg: MessageReply;
      try {
        msg = (await gmailGet(access.accessToken, `/messages/${id}`, { format: "full" }, f)) as MessageReply;
      } catch {
        summary.errors += 1; // 記録しない：次の読み込みでもう一度
        continue;
      }
      summary.read += 1;
      const receivedAt = typeof msg.internalDate === "string" && /^\d+$/.test(msg.internalDate) ? new Date(Number(msg.internalDate)) : null;
      const text = msg.payload ? extractMailText(msg.payload) : null;
      let result: "draft" | "shipping" | "not_order" | "duplicate" | "error";
      let draftId: number | null = null;
      let detail: string;
      let events: MailEvent[] = [];
      let shop = "";
      const ship = text ? parseShippingMail(text) : null;
      if (!text) {
        result = "not_order";
        detail = "本文がない";
      } else if (ship) {
        // 発送・配達のメール（注文確認メールとしては読まない）
        events = ship.events;
        shop = ship.supplierName;
        if (events.length > 0) {
          result = "shipping";
          const shipped = events.filter((e) => e.event === "shipped").length;
          detail = `${ship.supplierName}：${shipped > 0 ? `発送の知らせ（${shipped}個口）` : "配達済みの知らせ"}`;
        } else {
          result = "error";
          detail = `${ship.supplierName}の発送のメール：${ship.issues[0] ?? "読めませんでした。"}`.slice(0, 200);
          unreadable.push(ship.supplierName);
        }
      } else {
        const d = await createDraftFromMail(null, text, {
          kind: "email",
          ref: `gmail:${id}`,
          receivedOn: receivedAt ? todayJst(receivedAt) : null,
        });
        if (d.ok) {
          result = "draft";
          draftId = d.id;
          detail = "下書きを作った";
        } else if (d.existingDraftId || d.existingPurchaseId) {
          result = "duplicate";
          detail = d.message.slice(0, 200);
        } else if (d.message.includes("対応しているショップ")) {
          // 対応しているショップの注文・発送のメールらしいのに読めない → メールの形が変わったかもしれない
          const shop = looksLikeShopMail(text);
          result = shop ? "error" : "not_order";
          detail = shop
            ? `${shop}の注文・発送のメールらしいが読めない（メールの形が変わったかもしれない）`
            : "注文確認メールではない（対応していないショップ）";
          if (shop) unreadable.push(shop);
        } else {
          result = "error";
          detail = d.message.slice(0, 200);
        }
      }
      if (result === "draft") summary.drafts += 1;
      else if (result === "shipping") summary.shipping += 1;
      else if (result === "duplicate") summary.duplicate += 1;
      else if (result === "not_order") summary.notOrder += 1;
      else summary.errors += 1;
      await withActor(actor, async (c) => {
        const r = await c.query(
          `INSERT INTO core.gmail_messages (message_id, connection_id, received_at, result, draft_id, detail)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (message_id) DO NOTHING`,
          [id, access.connectionId, receivedAt, result, draftId, detail],
        );
        if (r.rowCount !== 1) return; // ほかの読み込みが先に記録した
        for (const e of events) {
          await c.query(
            `INSERT INTO core.purchase_mail_events (message_id, parser, supplier_name, order_no, event, carrier, tracking_no, occurred_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT DO NOTHING`,
            [id, ship?.parser, shop, e.orderNo, e.event, e.carrier, e.trackingNo, receivedAt ?? new Date()],
          );
        }
      });
    }

    await withActor(actor, async (c) => {
      await c.query(`UPDATE core.gmail_connections SET last_read_at = now(), last_error = NULL WHERE id = $1`, [access.connectionId]);
      // 発送・配達の知らせを、見つかった仕入れに反映する（下書きが確定されるのを待っていたものも）
      await applyWaitingMailEvents(c);
      // ショップのメールなのに読めなかった → ショップがメールの形を変えたかもしれないので、ToDo（代表）で知らせる
      if (unreadable.length > 0) {
        await notifyOnce(
          c,
          UNREADABLE_TODO,
          "仕入れのメールで読めないものがありました",
          `${[...new Set(unreadable)].join("・")}のメールが読めませんでした。ショップがメールの形を変えたかもしれません。` +
            "このメールの注文は、下書き・発送の登録ができていません。仕入れ →「仕入れを登録」から手で登録し、" +
            "そのメールを（宛名・住所・電話番号を黒く塗ってから）開発に渡してください。読めなかったメールは設定 →「Gmail」で見られます：/settings/gmail",
          "ceo",
        );
      }
      // 確定待ちの下書きがあれば ToDo（工場長）、なくなれば閉じる
      const open = await c.query<{ n: number }>(`SELECT count(*)::int AS n FROM core.purchase_drafts WHERE status = 'open'`);
      if (open.rows[0].n > 0) {
        await notifyOnce(
          c,
          DRAFT_TODO,
          "仕入れの下書きを確かめてください",
          "注文確認メールから仕入れの下書きができています。仕入れ →「下書き」で、部品の型番を選んで確定してください：/purchases/drafts",
          "factory_manager",
        );
      } else {
        const t = await findOpenTask(c, "system", DRAFT_TODO);
        if (t) await completeTask(c, { kind: "system" }, t.id, null, { auto: true });
      }
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "不明なエラー";
    await finish(false, message);
    return { ok: false, error: message };
  }
  await finish(true, null);
  return { ok: true, summary };
}

export type GmailLogRow = { messageId: string; receivedAt: Date | null; result: string; draftId: number | null; detail: string | null; processedAt: Date };

/** 最近読んだメールの結果（本文・件名は持っていない） */
export async function listGmailLog(limit = 30): Promise<GmailLogRow[]> {
  return query<GmailLogRow>(
    `SELECT message_id AS "messageId", received_at AS "receivedAt", result, draft_id AS "draftId", detail, processed_at AS "processedAt"
       FROM core.gmail_messages ORDER BY processed_at DESC LIMIT $1`,
    [limit],
  );
}
