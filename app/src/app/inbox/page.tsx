import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Loading, Tag } from "@/components/ui";
import { canManage, requireInbox } from "@/lib/auth/session";
import { ymd, ymdHm } from "@/lib/format";
import { unitStatusLabel } from "@/lib/labels";
import {
  getConversation,
  inboxCounts,
  inboxReady,
  listInbox,
  type ConversationDetail,
  type InboxChannel,
  type InboxCounts,
  type InboxRow,
} from "@/lib/pii/inbox";
import { lineConfigFromEnv } from "@/lib/line/calc";
import { gmailThreadUrl, STATUS_ACTIONS, statusView, type ConversationStatus } from "@/lib/pii/inbox-calc";
import { getGmailConnection } from "@/lib/gmail/connection";
import { replyDraftJob, type ReplyDraftJob } from "@/lib/ai/gateway";
import { getSignatures, type Signatures } from "@/lib/inbox-settings";
import { setStatusAction } from "./actions";
import { EraseCustomer } from "./erase";
import { ReplyBox } from "./reply";

export const metadata: Metadata = { title: "受信箱" };

// 受信箱（仕様書 F2）。LINE・Amazon の購入者メッセージ・Gmail（問い合わせ用のアドレス）をまとめて見る。
// 件名・相手・本文は個人情報の窓口から読む。返信は「承認して送る」を押したときだけ、届いたところ（Gmail・LINE・ページ）に送る（ルール4）。
// 返信の下書きはローカルLLMが作る（新しく届いた会話は自動で頼む）。下書きは人が確かめて直してから送る。

const TABS: { ch: InboxChannel; label: string }[] = [
  { ch: "line", label: "LINE" },
  { ch: "amazon", label: "Amazonメッセージ" },
  { ch: "gmail", label: "Gmail" },
  { ch: "page", label: "製品・注文ページ" },
];

const CH_INFO: Record<InboxChannel, { info: string; tag: string; tagClass: string }> = {
  line: { info: "LINE 公式アカウントの1対1のトーク · 1人につき会話は1つ", tag: "LINE", tagClass: "bg-[#dff0e3] text-[#1b5129]" },
  amazon: { info: "Amazon の通知メールから取り込み · 受け取ってから24時間以内に返信", tag: "Amazon", tagClass: "bg-[#f3e9d6] text-[#5e4210]" },
  gmail: { info: "問い合わせ用のアドレスを集約 · 返信は受け取ったアドレスから", tag: "Gmail", tagClass: "bg-[#e6ecfc] text-[#1a44b8]" },
  page: { info: "シールの QR のページと、ご注文のページから届いたお問い合わせ · 返信は同じページに出ます", tag: "ページ", tagClass: "bg-stone-200 text-stone-800" },
};

const ACTION_LABEL: Record<ConversationStatus, string> = {
  waiting_customer: "ほかで返信した（返事待ちへ）",
  closed: "対応不要（閉じる）",
  spam: "迷惑メールにする",
  needs_reply: "受信箱に戻す（要対応）",
};

type Params = { ch: InboxChannel; box: string; id: number | null };

function parseParams(sp: Record<string, string | string[] | undefined>): Params {
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : "");
  const ch = (["line", "amazon", "gmail", "page"] as const).find((c) => c === one(sp.ch)) ?? "amazon";
  const box = ch === "gmail" ? one(sp.box) || "all" : "all";
  const id = /^\d{1,12}$/.test(one(sp.id)) ? Number(one(sp.id)) : null;
  return { ch, box, id };
}

function href(p: { ch: InboxChannel; box?: string; id?: number | null }): string {
  const q = new URLSearchParams({ ch: p.ch });
  if (p.box && p.box !== "all") q.set("box", p.box);
  if (p.id) q.set("id", String(p.id));
  return `/inbox?${q.toString()}`;
}

export default function InboxPage({ searchParams }: PageProps<"/inbox">) {
  return (
    <main className="flex w-full flex-1 flex-col gap-4 px-4 py-7 sm:px-8">
      <Suspense fallback={<Loading />}>
        <Inbox searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Inbox({ searchParams }: { searchParams: PageProps<"/inbox">["searchParams"] }) {
  const p = parseParams(await searchParams);
  const viewer = await requireInbox(href(p));
  if (!inboxReady()) {
    return (
      <>
        <h1 className="text-2xl font-bold">受信箱</h1>
        <p role="status" className="rounded-md bg-[#fdebd9] px-4 py-3 text-sm text-[#7a2e05]">
          個人情報の窓口（暗号の鍵と接続先）がない環境なので、受信箱は使えません。本番・検証では docs/deploy.md の手順18、開発では npm run db:seed で用意できます。
        </p>
      </>
    );
  }
  const counts = await inboxCounts();
  const spam = p.box === "spam";
  const mailbox = p.ch === "gmail" && !spam && p.box !== "all" ? p.box : null;
  const list = await listInbox({ channel: p.ch, mailbox, spam });
  const curId = p.id ?? list[0]?.id ?? null;
  const [cur, gmail, aiJob, signatures] = await Promise.all([
    curId ? getConversation(curId) : null,
    getGmailConnection(),
    curId ? replyDraftJob(curId) : null,
    getSignatures(),
  ]);
  const canSend = gmail?.status === "active" && gmail.canSend;
  const now = new Date();

  return (
    <>
      <header className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-2xl font-bold">受信箱</h1>
          <span className="text-sm text-stone-600">{CH_INFO[p.ch].info}</span>
        </div>
        <nav aria-label="チャネル" className="flex flex-wrap border-b border-[#cfcfc8]">
          {TABS.map((t) => {
            const n = counts.needsReply[t.ch];
            const on = t.ch === p.ch;
            return (
              <Link
                key={t.ch}
                href={href({ ch: t.ch })}
                aria-current={on ? "page" : undefined}
                className={`-mb-px flex min-h-12 items-center gap-2 border-b-[3px] px-5 text-[15px] ${
                  on ? "border-stone-900 font-bold text-stone-900" : "border-transparent font-medium text-stone-700"
                }`}
              >
                {t.label}
                <span className={`rounded-full px-2 text-xs font-bold ${n > 0 ? "bg-[#fdebd9] text-[#7a2e05]" : "bg-stone-200 text-stone-700"}`}>{n}</span>
              </Link>
            );
          })}
        </nav>
        {p.ch === "gmail" && <MailboxChips counts={counts} box={p.box} />}
      </header>

      {spam && (
        <p className="rounded-lg border border-dashed border-[#cfcfc8] bg-white px-4 py-3 text-sm text-stone-700">
          受信箱から外した会話です（人が「迷惑メールにする」を押したもの、営業メールとしてルール・AI が外したもの）。間違えたときは「受信箱に戻す」で戻せます。戻した送り主のメールは、次から外しません。注文番号・管理番号があるもの、お客様・仕入先・前に返信した相手からのものは外しません。
        </p>
      )}

      {p.ch === "line" && list.length === 0 && !lineConfigFromEnv() ? (
        <p className="rounded-lg border border-stone-300 bg-white px-5 py-4 text-sm leading-7 text-stone-700">
          LINE はまだつないでいません。docs/deploy.md の手順24でつなぐと、ここに会話が届きます。
        </p>
      ) : list.length === 0 ? (
        <p role="status" className="rounded-md bg-green-100 px-4 py-3 text-green-950">
          {spam ? "迷惑メールにした会話はありません。" : p.ch === "page" || p.ch === "line" ? "まだお問い合わせはありません。" : "まだ会話はありません。届いたメールは5分ごとに取り込みます。"}
        </p>
      ) : (
        <div className="flex flex-wrap items-stretch gap-4">
          <ConversationList list={list} p={p} curId={cur?.id ?? null} now={now} />
          {cur ? <ConversationView c={cur} now={now} canSend={canSend} aiJob={aiJob} signatures={signatures} /> : <p className="flex-[999_1_440px] text-sm text-stone-600">会話が見つかりません。</p>}
          {cur && <ContextPanel c={cur} canErase={canManage(viewer) && cur.channel === "page" && cur.counterpart !== null} />}
        </div>
      )}
    </>
  );
}

function MailboxChips({ counts, box }: { counts: InboxCounts; box: string }) {
  const chips: { key: string; label: string; n: number }[] = [
    { key: "all", label: "すべて", n: counts.mailboxes.reduce((s, m) => s + m.total, 0) },
    ...counts.mailboxes.filter((m) => m.mailbox).map((m) => ({ key: m.mailbox!, label: m.mailbox!.replace(/@.*$/, "@"), n: m.total })),
    { key: "spam", label: "迷惑メール", n: counts.spam },
  ];
  return (
    <div role="group" aria-label="受け取ったアドレスで絞り込み" className="flex flex-wrap items-center gap-2">
      {chips.map((c) => {
        const on = c.key === box;
        return (
          <Link
            key={c.key}
            href={href({ ch: "gmail", box: c.key })}
            aria-current={on ? "page" : undefined}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm ${
              on ? "border-stone-900 bg-stone-900 text-white" : "border-[#cfcfc8] bg-white text-stone-900"
            } ${c.key === "spam" ? "border-dashed" : ""}`}
          >
            {c.label}
            <span className="font-mono text-xs opacity-80">{c.n}</span>
          </Link>
        );
      })}
    </div>
  );
}

function refOf(r: { mgmtNo: string | null; orderNo: string | null; mailbox: string | null; subject: string; channel: InboxChannel }): string {
  const ids = [r.mgmtNo, r.orderNo ? `注文 ${r.orderNo}` : null].filter(Boolean).join(" · ");
  if (r.channel === "gmail") return [r.mailbox?.replace(/@.*$/, "@"), r.subject || "（件名なし）"].filter(Boolean).join(" · ") + (ids ? ` · ${ids}` : "");
  return ids || r.subject;
}

function ConversationList({ list, p, curId, now }: { list: InboxRow[]; p: Params; curId: number | null; now: Date }) {
  return (
    <section aria-label="会話の一覧" className="max-h-[820px] min-w-0 flex-[1_1_300px] self-start overflow-y-auto rounded-lg border border-stone-300 bg-white">
      <ul>
        {list.map((r) => {
          const st = statusView(r.status, r.replyDueAt, now);
          const on = r.id === curId;
          return (
            <li key={r.id} className="border-b border-[#ededE8] last:border-b-0">
              <Link
                href={href({ ch: p.ch, box: p.box, id: r.id })}
                aria-current={on ? "true" : undefined}
                className={`flex flex-col gap-1.5 px-4 py-3.5 ${on ? "bg-[#eef2fd]" : "hover:bg-stone-50"}`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{r.name}</span>
                  <span className="whitespace-nowrap font-mono text-xs text-stone-600">{ymdHm(r.lastAt).slice(5)}</span>
                </span>
                <span className="truncate font-mono text-xs text-stone-600">{refOf(r)}</span>
                <span className="truncate text-sm text-stone-700">{r.preview}</span>
                <span className="flex flex-wrap items-center gap-1.5">
                  <Tag tone={st.tone}>{st.label}</Tag>
                  {r.spamReason && <span className="text-xs text-stone-600">{r.spamReason}</span>}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function ConversationView({
  c,
  now,
  canSend,
  aiJob,
  signatures,
}: {
  c: ConversationDetail;
  now: Date;
  canSend: boolean;
  aiJob: ReplyDraftJob | null;
  signatures: Signatures;
}) {
  const st = statusView(c.status, c.replyDueAt, now);
  const gmail = gmailThreadUrl(c.threadId);
  return (
    <section aria-label="会話" className="flex min-w-0 flex-[999_1_440px] flex-col rounded-lg border border-stone-300 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-stone-300 px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className={`rounded px-2 py-0.5 text-[11px] font-medium ${CH_INFO[c.channel].tagClass}`}>{CH_INFO[c.channel].tag}</span>
          <h2 className="text-base font-bold">{c.name}</h2>
          {c.subject && <span className="text-xs text-stone-600">{c.subject}</span>}
        </div>
        <Tag tone={st.tone}>{st.label}</Tag>
      </div>
      {c.status === "spam" && c.spamReason && (
        <p className="border-b border-stone-300 bg-stone-50 px-5 py-2.5 text-sm text-stone-700">
          受信箱から外した理由：{c.spamReason}
          {c.spamSource !== "human" && "（自動）。営業メールでなければ「受信箱に戻す」を押してください。この送り主は次から外しません。"}
        </p>
      )}
      <div className="flex flex-1 flex-col gap-3.5 bg-[#fafaf7] p-5">
        {c.messages.map((m) => {
          const me = m.direction === "out";
          return (
            <div key={m.id} className={`flex max-w-[560px] flex-col gap-1 ${me ? "items-end self-end" : "items-start"}`}>
              <span className="text-[11px] text-stone-600">
                {m.authorKind === "auto_reply" ? "自動の案内" : me ? (m.status === "sent" ? "こちら（送信済み）" : "こちら") : c.name} · <span className="font-mono">{ymdHm(m.at)}</span>
              </span>
              <div
                className={`whitespace-pre-line px-3.5 py-2.5 text-sm leading-7 ${
                  me ? "rounded-[12px_4px_12px_12px] bg-[#e6ecfc]" : "rounded-[4px_12px_12px_12px] border border-stone-300 bg-white"
                }`}
              >
                {m.text}
              </div>
              {m.fullText.trim() !== m.text && (
                <details className="text-xs text-stone-600">
                  <summary className="cursor-pointer">引用・署名を含む全文</summary>
                  <div className="mt-1 max-h-80 overflow-y-auto whitespace-pre-line rounded border border-stone-300 bg-white p-3 text-xs leading-6 text-stone-700">
                    {m.fullText}
                  </div>
                </details>
              )}
            </div>
          );
        })}
      </div>
      <div className="flex flex-col gap-3 border-t border-stone-300 px-5 py-3.5">
        {c.status !== "spam" && (c.mailbox || c.channel === "line" || (c.channel === "page" && c.counterpart !== null)) && (
          <ReplyBox
            key={`${c.id}-${c.messages.length}-${c.draft?.byAi ? c.draft.id : 0}`}
            id={c.id}
            from={c.mailbox}
            via={c.channel === "page" || c.channel === "line" ? c.channel : "mail"}
            toLabel={c.channel === "amazon" ? "購入者（Amazon の中継アドレス）" : "お客様（届いたメールの返信先）"}
            draft={c.draft}
            canSend={c.channel === "line" ? lineConfigFromEnv() !== null : canSend || c.channel === "page"}
            canAskAi={c.status === "needs_reply"}
            signature={c.channel === "amazon" ? signatures.amazon : c.channel === "gmail" ? signatures.gmail : ""}
            aiJob={aiJob ? { status: aiJob.status, error: aiJob.error, stale: aiJob.status === "queued" && now.getTime() - aiJob.at.getTime() > 3 * 60_000 } : null}
          />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {STATUS_ACTIONS[c.status].filter((to) => c.channel !== "line" || to !== "spam").map((to) => (
            <form key={to} action={setStatusAction}>
              <input type="hidden" name="id" value={c.id} />
              <input type="hidden" name="to" value={to} />
              <button
                type="submit"
                className="inline-flex min-h-9 items-center rounded-md border border-[#cfcfc8] bg-white px-3.5 text-sm font-medium text-stone-900"
              >
                {ACTION_LABEL[to]}
              </button>
            </form>
          ))}
          {gmail && (
            <a href={gmail} target="_blank" rel="noreferrer" className="ml-auto text-sm">
              Gmail で開く
            </a>
          )}
        </div>
      </div>
    </section>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-3 text-sm">
      <span className="whitespace-nowrap text-stone-600">{k}</span>
      <span className="text-right">{v}</span>
    </div>
  );
}

function ContextPanel({ c, canErase }: { c: ConversationDetail; canErase: boolean }) {
  const matched = c.unit || c.order;
  return (
    <aside aria-label="ひもづいた個体・注文" className="flex min-w-0 flex-[1_1_300px] flex-col gap-4 self-start">
      <section className="flex flex-col gap-3 rounded-lg border border-stone-300 bg-white px-[18px] py-4">
        <p className={`rounded-md px-3 py-2.5 text-xs leading-6 ${matched ? "bg-[#dff0e3] text-[#1b5129]" : "bg-[#fdebd9] text-[#7a2e05]"}`}>
          {c.unit
            ? c.channel === "page"
              ? `「${c.unit.mgmtNo}」の製品のページから、メールアドレスを確かめて送られています`
              : `本文の「${c.unit.mgmtNo}」で個体を照合しました`
            : c.order
              ? c.channel === "page"
                ? "ご注文のページから、注文のメールアドレスを確かめて送られています"
                : `本文の注文番号で照合しました${c.order.isFba ? "。FBA の注文なので、個体（管理番号）はまだ分かりません" : ""}`
              : "管理番号・注文番号が見つかりませんでした。お客様に本体背面の管理番号（ZB- から始まる番号）を聞いてください"}
        </p>
        {c.unit && (
          <>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-medium text-stone-600">管理番号</h2>
              <Tag tone="blue">{unitStatusLabel[c.unit.status] ?? c.unit.status}</Tag>
            </div>
            <div className="font-mono text-xl font-medium">{c.unit.mgmtNo}</div>
            <div className="flex flex-col gap-1.5">
              <Row k="SKU" v={`${c.unit.skuCode}`} />
              <Row k="お客様への発送" v={c.unit.warrantyStart ?? "まだ分からない"} />
              <Row k="保証期限" v={c.unit.warrantyEnd ?? "—"} />
            </div>
            <Link href={`/trace/${c.unit.mgmtNo}`} className="inline-flex min-h-9 items-center justify-center rounded-md border border-[#cfcfc8] px-3.5 text-sm font-medium text-stone-900 no-underline">
              個体トレース
            </Link>
          </>
        )}
        {c.order && (
          <>
            <div className="flex items-center justify-between gap-2 border-t border-[#ededE8] pt-3 first:border-t-0 first:pt-0">
              <h2 className="text-[13px] font-medium text-stone-600">注文</h2>
              <Tag>{c.order.isFba ? "FBA" : c.order.direct ? "直販" : "自社出荷"}</Tag>
            </div>
            <div className="font-mono text-base font-medium">{c.order.orderNo}</div>
            <div className="flex flex-col gap-1.5">
              <Row k="SKU" v={c.order.skus.join("・") || "—"} />
              <Row k="注文日" v={ymd(c.order.orderedAt)} />
              <Row k="配達" v={ymd(c.order.deliveredAt)} />
            </div>
            <Link href={c.order.direct ? `/direct/${c.order.id}` : `/trace?q=${encodeURIComponent(c.order.orderNo)}`} className="inline-flex min-h-9 items-center justify-center rounded-md border border-[#cfcfc8] px-3.5 text-sm font-medium text-stone-900 no-underline">
              {c.order.direct ? "注文の画面" : "注文から探す"}
            </Link>
          </>
        )}
      </section>
      <section className="flex flex-col gap-1.5 rounded-lg border border-stone-300 bg-white px-[18px] py-4">
        <h2 className="text-[13px] font-medium text-stone-600">お客様・送信元</h2>
        <div className="text-[15px] font-bold">{c.name}</div>
        {c.counterpart && <div className="break-all text-sm text-stone-700">{c.counterpart}</div>}
        <div className="text-sm text-stone-700">{c.history > 0 ? `同じ相手との、ほかの会話 ${c.history}件` : "はじめてのやり取り"}</div>
        {canErase && <EraseCustomer key={c.id} id={c.id} />}
      </section>
    </aside>
  );
}
