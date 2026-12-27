import "server-only";
import { notifyOnce } from "@/lib/amazon/order-sync";
import { getPool, query, withActor, type Actor } from "@/lib/db";
import type { PoolClient } from "pg";
import { gmailConfigFromEnv, gmailGet, newMailQuery, type Fetch, type GmailConfig } from "@/lib/gmail/client";
import { getGmailAccess, reportGmailHealth } from "@/lib/gmail/connection";
import { detachedTextParts, mailTexts, type GmailPart } from "@/lib/gmail/mime";
import { todayJst } from "@/lib/format";
import { MAIL_SHOPS, SHOP_OF_PARSER, UNKNOWN_SHOP_PREFIX } from "@/lib/ai/read-order-mail-calc";
import { isFbaSaleNotice, isPersonalSender, looksLikeAnyOrderMail, looksLikeShopMail, originalSender, senderDomain } from "@/lib/order-mail";
import { createDraftFromMail } from "@/lib/purchase-drafts";
import { applyWaitingMailEvents } from "@/lib/purchase-mail-events";
import { clearOwnSaleMail, isOwnSaleMail, OWN_SALE_DETAIL } from "@/lib/own-sale-mail";
import { parseShippingMail, type MailEvent } from "@/lib/shipping-mail";
import { completeTask, findOpenTask } from "@/lib/tasks";

// 仕入れ用のアドレスに届いた注文確認メールを Gmail から読み、仕入れの下書きを作る（仕様書 F3）。
// 発送・配達のメールなら、注文番号・運送会社・追跡番号を読み、仕入れの「モノ」の状態を進める（purchase-mail-events.ts）。
// 対応しているショップの注文・発送のメールらしいのに読めなければ、ローカルLLMに読ませる仕事を積む（ai/jobs.ts の read_order_mail）。
//   ・まだ読んでいないメールだけを読む。結果（下書き・発送の知らせ・注文のメールではない・もうある・読めない）と Gmail の ID だけを残す
//   ・読み方を新しくしたら（MAIL_READER を上げる）、前に「注文のメールではない」「読めない」としたメールを、日数の範囲で一度だけ読み直す
//   ・本文は読み取りに使うだけで、保存もログもしない（宛名・住所が入るため）。下書きは人が確かめて確定する
//   ・下書きができたら、確かめる ToDo（工場長）を出す。確定待ちがなくなれば閉じる

const KIND = "gmail_purchases";
const MAX_MESSAGES = 1000;
/** 1回で読むメールの数（多いときは、もう一度押すと続きを読む） */
const MAX_READ_PER_RUN = 150;
/**
 * 読み方の版（core.gmail_messages.reader）。対応するショップや見分け方を足したら、1つ上げる。
 * 2：どのショップも AI が読む・Claude に回せるメールを増やした（2026年12月）
 * 3：文字コードを中身でも見分ける・text/plain が注文らしくなければ HTML を読む・別になっている本文も取る（2026年12月）
 * 4：自社が Amazon で売った注文の知らせを、仕入れにしない（2026年12月）
 */
const MAIL_READER = 4;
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
  /** 読んだうち、前に「注文ではない」「読めない」としていて読み直したもの */
  reread?: number;
  /** まだ読んでいないメール（多すぎて次に回したもの） */
  remaining?: number;
};
export type GmailImportResult = { ok: true; summary: GmailImportSummary } | { ok: false; error: string; needsReauth?: boolean };

type ListReply = { messages?: { id?: unknown }[]; nextPageToken?: unknown };
type MessageReply = { id?: unknown; internalDate?: unknown; payload?: GmailPart };

/** メールを1通読む。大きいメールは本文が別になっているので、それも取る */
async function getMail(accessToken: string, id: string, f: Fetch): Promise<MessageReply> {
  const msg = (await gmailGet(accessToken, `/messages/${id}`, { format: "full" }, f)) as MessageReply;
  for (const p of msg.payload ? detachedTextParts(msg.payload) : []) {
    const a = (await gmailGet(accessToken, `/messages/${id}/attachments/${p.body!.attachmentId}`, {}, f)) as { data?: unknown };
    if (typeof a.data === "string") p.body!.data = a.data;
  }
  return msg;
}

/** 仕入れとして読む本文。text/plain が「HTML で見てください」のように注文らしくなく、HTML が注文らしければ HTML を読む */
function orderMailText(payload: GmailPart | undefined): string | null {
  const texts = payload ? mailTexts(payload) : [];
  return texts.find((t) => looksLikeShopMail(t) !== null || looksLikeAnyOrderMail(t)) ?? texts[0] ?? null;
}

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
    // 新しいメールの ID（最近 days 日。多くても MAX_MESSAGES 通）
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
    // 記録のあるメールは読まない。ただし、前の読み方で「注文ではない」「読めない」としたものは読み直す（AI が見て注文ではないとしたものは除く）
    // AI が Amazon の注文・発送として読んだものは、自社の販売の知らせでないかだけを、一度確かめ直す（check_sale）
    const known = await query<{ id: string; stale: boolean; check_sale: boolean }>(
      `SELECT message_id AS id, (reader < $2 AND result IN ('not_order', 'error') AND ai_read_at IS NULL) AS stale,
              (reader < $2 AND result IN ('draft', 'shipping') AND ai_read_at IS NOT NULL AND coalesce(shop, '') ILIKE '%amazon%') AS check_sale
         FROM core.gmail_messages WHERE message_id = ANY($1)`,
      [ids, MAIL_READER],
    );
    const done = new Set(known.filter((r) => !r.stale && !r.check_sale).map((r) => r.id));
    const stale = new Set(known.filter((r) => r.stale).map((r) => r.id));

    const checkSale = new Set(known.filter((r) => r.check_sale).map((r) => r.id));

    const unreadable: string[] = []; // 読めなかったショップのメール
    const todo = ids.filter((x) => !done.has(x));
    if (todo.length > MAX_READ_PER_RUN) summary.remaining = todo.length - MAX_READ_PER_RUN;
    for (const id of todo.slice(0, MAX_READ_PER_RUN)) {
      let msg: MessageReply;
      try {
        msg = await getMail(access.accessToken, id, f);
      } catch {
        summary.errors += 1; // 記録しない：次の読み込みでもう一度
        continue;
      }
      summary.read += 1;
      if (stale.has(id)) summary.reread = (summary.reread ?? 0) + 1;
      const receivedAt = typeof msg.internalDate === "string" && /^\d+$/.test(msg.internalDate) ? new Date(Number(msg.internalDate)) : null;
      const text = orderMailText(msg.payload);
      const ownSale = text !== null && (await isOwnSaleMail(getPool(), text));
      if (checkSale.has(id)) {
        if (ownSale) summary.notOrder += 1;
        await withActor(actor, async (c) => {
          if (ownSale) await clearOwnSaleMail(c, id, MAIL_READER);
          else await c.query(`UPDATE core.gmail_messages SET reader = $2 WHERE message_id = $1`, [id, MAIL_READER]);
        });
        continue;
      }
      let result: "draft" | "shipping" | "not_order" | "duplicate" | "error";
      let draftId: number | null = null;
      let detail: string;
      let events: MailEvent[] = [];
      let shop = "";
      let seenShop: string | null = null; // もうある注文のショップ・注文ではないメールの送り主のドメイン（画面のため。AI には読ませない）
      let aiShop: string | null = null; // ローカルLLMに読ませるショップ（決まった形で読めなかった注文・発送のメール）
      // 送り主。個人のアドレス（お客様かもしれない）は、AI に読ませず、ドメインも残さない（Claude に回さないため）
      const from = originalSender((name) => headerOf(msg.payload, name), config.domain);
      const personal = isPersonalSender(from);
      const ship = text && !ownSale ? parseShippingMail(text) : null;
      if (!text) {
        result = "not_order";
        detail = "本文がない";
      } else if (ownSale) {
        // 決まった形で読んで下書きを作ることはしない。注文・発送のメールらしければ、ほかのメールと同じように AI が読む（読んだあとも仕入れにはしない）
        aiShop = personal ? null : isFbaSaleNotice(text) ? "Amazon.co.jp" : looksLikeShopMail(text);
        result = aiShop ? "error" : "not_order";
        detail = aiShop ? "自社が Amazon で売った注文の知らせらしい。AI が読む（仕入れにはしない）" : OWN_SALE_DETAIL;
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
          aiShop = SHOP_OF_PARSER[ship.parser] ?? null;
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
        } else if (d.needsAi) {
          // 決まった形では明細か合計が読めない（ショップがメールの形を変えた）→ AI に読ませる
          const aiName = SHOP_OF_PARSER[d.needsAi] ?? null;
          result = "error";
          detail = `${aiName ?? "ショップ"}の注文のメール：決まった形では明細か合計が読めないので、AI が読む`;
          aiShop = aiName;
        } else if (d.existingDraftId || d.existingPurchaseId) {
          result = "duplicate";
          detail = d.message.slice(0, 200);
          seenShop = looksLikeShopMail(text);
        } else if (d.message.includes("対応しているショップ")) {
          // 対応しているショップの注文・発送のメールらしいのに読めない → メールの形が変わったかもしれない
          const shop = personal ? null : looksLikeShopMail(text);
          // 決まったショップでなくても、注文・発送のメールらしければ AI に読ませる（送り主のドメインをショップの名前にする）
          const domain = !personal && !shop && looksLikeAnyOrderMail(text) ? senderDomain(from) : null;
          result = shop || domain ? "error" : "not_order";
          detail = shop
            ? `${shop}の注文・発送のメールらしいが読めない（メールの形が変わったかもしれない）`
            : domain
              ? `${domain} からの注文・発送のメールらしい。AI が読む`
              : personal
                ? "購入者か個人のアドレスからのメールなので、仕入れとして読まない"
                : "注文確認メールではない（注文・発送のメールらしくない）";
          if (shop) {
            unreadable.push(shop);
            aiShop = shop;
          } else if (domain) aiShop = `${UNKNOWN_SHOP_PREFIX}${domain}`;
        } else {
          result = "error";
          detail = d.message.slice(0, 200);
        }
      }
      const sender = result === "not_order" && !personal ? senderDomain(from) : null;
      if (sender) seenShop = `${UNKNOWN_SHOP_PREFIX}${sender}`;
      if (result === "draft") summary.drafts += 1;
      else if (result === "shipping") summary.shipping += 1;
      else if (result === "duplicate") summary.duplicate += 1;
      else if (result === "not_order") summary.notOrder += 1;
      else summary.errors += 1;
      await withActor(actor, async (c) => {
        const r = await c.query<{ id: number }>(
          `INSERT INTO core.gmail_messages AS m (message_id, connection_id, received_at, result, draft_id, detail, shop, reader)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           ON CONFLICT (message_id) DO UPDATE SET result = EXCLUDED.result, draft_id = EXCLUDED.draft_id, detail = EXCLUDED.detail,
                  shop = EXCLUDED.shop, reader = EXCLUDED.reader, processed_at = now()
            WHERE m.reader < EXCLUDED.reader AND m.result IN ('not_order', 'error') AND m.ai_read_at IS NULL
           RETURNING id`,
          [id, access.connectionId, receivedAt, result, draftId, detail, aiShop ?? seenShop, MAIL_READER],
        );
        if (r.rowCount !== 1) return; // ほかの読み込みが先に記録した
        if (aiShop) await enqueueOrderMailJob(c, r.rows[0].id, null);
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
            "事務所のローカルLLMがもう一度読み、注文確認メールなら下書きを、発送のメールなら追跡番号を入れます。" +
            "ローカルLLMでも読めなかったメールは、仕入れ →「仕入れを登録」から手で登録し、" +
            "そのメールを（宛名・住所・電話番号を黒く塗ってから）開発に渡してください。読めなかったメールは設定 →「Gmail」で見られます：/settings/gmail",
          "ceo",
        );
      }
      await syncDraftTodo(c);
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "不明なエラー";
    await finish(false, message);
    return { ok: false, error: message };
  }
  await finish(true, null);
  return { ok: true, summary };
}

/** 確定待ちの下書きがあれば ToDo（工場長）、なくなれば閉じる */
export async function syncDraftTodo(c: PoolClient): Promise<void> {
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
}

/** 読めなかった注文のメールを、ローカルLLMに読ませる仕事を積む（待っている・読んでいる仕事があれば積まない） */
export async function enqueueOrderMailJob(c: PoolClient, gmailMessageRowId: number, actorId: number | null): Promise<boolean> {
  const open = await c.query(
    `SELECT 1 FROM core.ai_jobs WHERE kind = 'read_order_mail' AND subject_type = 'gmail_message' AND subject_id = $1 AND status IN ('queued', 'claimed')`,
    [gmailMessageRowId],
  );
  if (open.rowCount) return false;
  await c.query(
    `INSERT INTO core.ai_jobs (kind, route, subject_type, subject_id, created_by) VALUES ('read_order_mail', 'local', 'gmail_message', $1, $2)`,
    [gmailMessageRowId, actorId],
  );
  return true;
}

// ローカルLLMに渡すために、メールを Gmail から読み直す（本文は持っていないため）。テストでは Gmail をまねる
let gmailForJobs: { config: GmailConfig | null; f: Fetch } | null = null;
export function useGmailForTest(config: GmailConfig | null, f: Fetch): void {
  gmailForJobs = { config, f };
}

/** Gmail からメールの本文を読み直す（保存もログもしない） */
export async function readMailText(messageId: string): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const config = gmailForJobs ? gmailForJobs.config : gmailConfigFromEnv();
  const f = gmailForJobs?.f ?? fetch;
  if (!config) return { ok: false, error: "Gmail の設定がありません" };
  if (!/^[0-9a-f]{8,32}$/.test(messageId)) return { ok: false, error: "メールの ID の形がちがいます" };
  const access = await getGmailAccess(config, undefined, f);
  if (!access.ok) return { ok: false, error: `Gmail につながりません：${access.error}`.slice(0, 200) };
  try {
    const msg = await getMail(access.accessToken, messageId, f);
    const text = orderMailText(msg.payload);
    return text ? { ok: true, text } : { ok: false, error: "メールに本文がありません" };
  } catch {
    return { ok: false, error: "Gmail からメールを読めませんでした（消されたかもしれません）" };
  }
}

export type GmailLogRow = {
  id: number;
  messageId: string;
  receivedAt: Date | null;
  result: string;
  draftId: number | null;
  detail: string | null;
  processedAt: Date;
  shop: string | null;
  aiReadAt: Date | null;
  /** ローカルLLMの読み取りの仕事（いちばん新しいもの） */
  aiJob: { status: string; error: string | null } | null;
};

/** 最近読んだメールの結果（本文・件名は持っていない） */
export async function listGmailLog(limit = 30): Promise<GmailLogRow[]> {
  return query<GmailLogRow>(
    `SELECT m.id::int AS id, m.message_id AS "messageId", m.received_at AS "receivedAt", m.result, m.draft_id AS "draftId", m.detail,
            m.processed_at AS "processedAt", m.shop, m.ai_read_at AS "aiReadAt",
            (SELECT json_build_object('status', j.status, 'error', j.error) FROM core.ai_jobs j
              WHERE j.kind = 'read_order_mail' AND j.subject_type = 'gmail_message' AND j.subject_id = m.id
              ORDER BY j.id DESC LIMIT 1) AS "aiJob"
       FROM core.gmail_messages m ORDER BY m.processed_at DESC LIMIT $1`,
    [limit],
  );
}

export type ShopMailCount = {
  shop: string;
  /** 仕入れにした・確定待ちの下書き・経費など（閉じた下書き）・発送や配達の知らせ・もうある・AI の順番待ち・読めない・AI が注文ではないと見た */
  purchased: number;
  open: number;
  closed: number;
  shipping: number;
  duplicate: number;
  waiting: number;
  unreadable: number;
  notOrder: number;
};

/** ショップごとの、受け取ったメールの結果の件数（注文らしくないメールは数えない） */
export async function listShopMailCounts(days = 60): Promise<ShopMailCount[]> {
  const rows = await query<{ shop: string; bucket: Exclude<keyof ShopMailCount, "shop">; n: number }>(
    `SELECT shop, bucket, count(*)::int AS n
       FROM (SELECT coalesce(s.name, d.supplier_name,
                             (SELECT e.supplier_name FROM core.purchase_mail_events e WHERE e.message_id = m.message_id ORDER BY e.id LIMIT 1),
                             m.shop, '（店の名前が分からない）') AS shop,
                    CASE WHEN m.result = 'draft' AND d.status = 'confirmed' THEN 'purchased'
                         WHEN m.result = 'draft' AND d.status = 'open' THEN 'open'
                         WHEN m.result = 'draft' THEN 'closed'
                         WHEN m.result IN ('shipping', 'duplicate') THEN m.result
                         WHEN m.ai_read_at IS NOT NULL THEN 'notOrder'
                         WHEN EXISTS (SELECT 1 FROM core.ai_jobs j WHERE j.kind = 'read_order_mail' AND j.subject_type = 'gmail_message'
                                         AND j.subject_id = m.id AND j.status IN ('queued', 'claimed')) THEN 'waiting'
                         ELSE 'unreadable' END AS bucket
               FROM core.gmail_messages m
               LEFT JOIN core.purchase_drafts d ON d.id = m.draft_id
               LEFT JOIN core.suppliers s ON s.id = d.supplier_id
              WHERE m.result <> 'not_order' AND m.received_at > now() - make_interval(days => $1)) x
      GROUP BY shop, bucket`,
    [days],
  );
  const out = new Map<string, ShopMailCount>();
  for (const r of rows) {
    // 読めなかったメールの店は、仕入先と同じ名前にそろえる（コジマネット → コジマ、「?ドメイン」→ ドメイン）
    const shop = MAIL_SHOPS[r.shop]?.supplierName ?? (r.shop.startsWith(UNKNOWN_SHOP_PREFIX) ? r.shop.slice(1) : r.shop);
    const row = out.get(shop) ?? { shop, purchased: 0, open: 0, closed: 0, shipping: 0, duplicate: 0, waiting: 0, unreadable: 0, notOrder: 0 };
    row[r.bucket] += r.n;
    out.set(shop, row);
  }
  return [...out.values()].sort((a, b) => a.shop.localeCompare(b.shop, "ja"));
}

/** 「注文のメールではない」としたメールの、送り主のドメインごとの数（多い順）。sender が null は、個人のアドレスか、送り主が分からないもの。empty は、そのうち本文がなかった数 */
export async function listNotOrderSenders(days = 60): Promise<{ sender: string | null; n: number; empty: number }[]> {
  return query(
    `SELECT CASE WHEN left(shop, 1) = $2 THEN substr(shop, 2) ELSE shop END AS sender, count(*)::int AS n,
            (count(*) FILTER (WHERE detail = '本文がない'))::int AS empty
       FROM core.gmail_messages WHERE result = 'not_order' AND received_at > now() - make_interval(days => $1)
      GROUP BY 1 ORDER BY 2 DESC, 1`,
    [days, UNKNOWN_SHOP_PREFIX],
  );
}

/** 10分ごとの処理（60日分）が、最後に終わったときの様子：見つけた数と、まだ読んでいない数 */
export async function lastScheduledRead(): Promise<{ at: Date; listed: number; remaining: number } | null> {
  const [r] = await query<{ at: Date; listed: number; remaining: number }>(
    `SELECT finished_at AS at, coalesce((summary->>'listed')::int, 0) AS listed, coalesce((summary->>'remaining')::int, 0) AS remaining
       FROM core.integration_runs WHERE kind = $1 AND mode = 'scheduled' AND ok ORDER BY id DESC LIMIT 1`,
    [KIND],
  );
  return r ?? null;
}

function headerOf(p: GmailPart | undefined, name: string): string {
  return p?.headers?.find((h) => h.name?.toLowerCase() === name)?.value ?? "";
}
